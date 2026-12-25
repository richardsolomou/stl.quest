import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { eq } from 'drizzle-orm'
import type { FileStat, WebDAVClient } from 'webdav'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RealtimeEventBus } from '../adapters/events'
import { UploadStaging } from '../adapters/staging'
import { WebDAVAssetStore } from '../adapters/webdav'
import { STALE_MODEL_COPY_MS } from '../core/modelCopyHold'
import { STLQuestService } from '../core/services'
import type { CopyModelOperation, Identity } from '../core/types'
import { DrizzleRepository } from '../db/repository'
import { requests, user } from '../db/schema'

const MINUTE = 60_000
const MODEL = 'solid dragon'
const owner: Identity = { id: 'owner', email: 'owner@example.com', name: 'Owner', role: 'admin' }

/** One WebDAV server every store in a test shares. It takes uploads in chunks, and `hold` keeps the next chunk waiting. */
function webdavServer() {
  const files = new Map<string, Buffer>()
  const removed: string[] = []
  let gate: { reached: () => void; released: Promise<void> } | undefined
  const missing = (key: string) => Object.assign(new Error(`missing ${key}`), { status: 404 })
  const client = {
    getDAVCompliance: async () => ({ compliance: ['sabredav-partialupdate'], server: 'sabre' }),
    stat: async (key: string) => {
      if (key.endsWith('/')) return { type: 'directory' } as FileStat
      const file = files.get(key)
      if (!file) throw missing(key)
      return { type: 'file', size: file.byteLength } as FileStat
    },
    putFileContents: async (key: string, bytes: Buffer) => files.set(key, bytes),
    partialUpdateFileContents: async (key: string, start: number, _end: number, chunk: Buffer) => {
      if (start > 0 && gate) {
        const held = gate
        gate = undefined
        held.reached()
        await held.released
      }
      const file = files.get(key)
      if (!file) throw missing(key)
      files.set(key, Buffer.concat([file.subarray(0, start), chunk, file.subarray(start + chunk.byteLength)]))
    },
    createReadStream: (key: string) =>
      Readable.from(
        files
          .get(key)!
          .toString()
          .match(/.{1,4}/g)!
          .map((part) => Buffer.from(part)),
      ),
    deleteFile: async (key: string) => {
      if (!files.delete(key)) throw missing(key)
      removed.push(key)
    },
  } as unknown as WebDAVClient
  return {
    files,
    removed,
    hold: () => {
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      const reached = new Promise<void>((resolve) => (gate = { reached: resolve, released }))
      return { reached, release }
    },
    store: () =>
      new WebDAVAssetStore(
        { adapter: 'webdav', endpoint: 'https://dav.example.com', root: 'prints', username: 'u', password: 'p' },
        client,
        4,
      ),
  }
}

describe('store model copies on a slow WebDAV server', () => {
  let root: string
  let repository: DrizzleRepository
  let remote: ReturnType<typeof webdavServer>
  let requestId: string
  let payload: CopyModelOperation
  const exception = vi.fn()

  /** A server process: its own service and asset store over the shared database and WebDAV server. */
  const server = (database: DrizzleRepository = repository) =>
    new STLQuestService(
      database,
      remote.store(),
      new UploadStaging(root),
      new RealtimeEventBus(() => false, 'farm'),
      { capture: () => undefined, exception },
      { remove: async () => undefined },
    )

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-store-copies-'))
    repository = await DrizzleRepository.open(path.join(root, 'stlquest.sqlite'))
    const at = new Date()
    await repository.database
      .insert(user)
      .values({ id: owner.id, name: 'Owner', email: owner.email, emailVerified: true, createdAt: at, updatedAt: at })
      .run()
    remote = webdavServer()
    const print = { quantity: 1, ownerUserId: owner.id, sourceUrl: 'https://example.com/dragon' }
    const sourceRequestId = await repository.createRequest({ name: 'Dragon', ...print })
    requestId = await repository.createRequest({ name: 'Ordered dragon', ...print })
    const store = remote.store()
    const sourcePath = store.createPath(sourceRequestId, 'dragon.stl')
    payload = {
      kind: 'copyModel',
      requestId,
      sourceRequestId,
      sourcePath,
      destinationPath: store.createPath(requestId, 'dragon.stl'),
      fileName: 'dragon.stl',
    }
    await repository.database
      .update(requests)
      .set({ fileName: 'dragon.stl', filePath: sourcePath })
      .where(eq(requests.id, sourceRequestId))
      .run()
    remote.files.set(`/prints/${sourcePath}`, Buffer.from(MODEL))
    exception.mockClear()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await repository.close()
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  /** Journals the copy and runs it until the WebDAV server holds half of the model and keeps the rest waiting. */
  async function startSlowCopy(service: STLQuestService) {
    await repository.beginOperation('copy', payload, Date.now())
    const upload = remote.hold()
    const copied = service.copyStoreModels(await repository.listOperations())
    await upload.reached
    expect(copy()).toBe(MODEL.slice(0, 4))
    return { copied, finish: upload.release }
  }

  const copy = () => remote.files.get(`/prints/${payload.destinationPath}`)?.toString()

  /** Lets minutes pass one at a time, with room between them for what each one starts to finish. */
  async function pass(minutes: number) {
    for (let minute = 0; minute < minutes; minute++) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      for (let turn = 0; turn < 20; turn++) await setImmediate()
    }
  }

  it('leaves an upload longer than the idle window to the server still writing it', async () => {
    const { copied, finish } = await startSlowCopy(server())
    await pass(STALE_MODEL_COPY_MS / MINUTE + 5)

    const other = server()
    expect(await other.recoverStoreModelCopies(Date.now())).toEqual([])
    await other.recoverOperations({ copiesIdleBefore: Date.now() - STALE_MODEL_COPY_MS })
    expect(remote.removed).toEqual([])
    expect(copy()).toBe(MODEL.slice(0, 4))

    finish()
    expect(await copied).toEqual([requestId])
    expect(copy()).toBe(MODEL)
    expect(await repository.getRequest(requestId)).toMatchObject({ filePath: payload.destinationPath })
    expect(await repository.listOperations()).toEqual([])
    expect(exception).not.toHaveBeenCalled()
  })

  it('replaces the partial file of a server that stopped, once the copy sits idle', async () => {
    await repository.beginOperation('copy', payload, Date.now())
    remote.files.set(`/prints/${payload.destinationPath}`, Buffer.from(MODEL.slice(0, 4)))
    const other = server()
    await pass(STALE_MODEL_COPY_MS / MINUTE - 1)
    expect(await other.recoverStoreModelCopies(Date.now())).toEqual([])

    await pass(2)
    expect(await other.recoverStoreModelCopies(Date.now())).toEqual([requestId])
    expect(copy()).toBe(MODEL)
  })

  it('stops an upload that cannot renew its claim before another server may take it, and leaves that server’s copy alone', async () => {
    const cutOff = Object.create(repository) as DrizzleRepository
    let reachable = true
    cutOff.claimOperation = async (...args) => {
      if (!reachable) throw new Error('database unreachable')
      return await repository.claimOperation(...args)
    }
    const { copied, finish } = await startSlowCopy(server(cutOff))
    reachable = false
    await pass(STALE_MODEL_COPY_MS / MINUTE - 1)
    finish()
    expect(await copied).toEqual([])
    expect(copy()).not.toBe(MODEL)

    // The database is back, and the copy is another server's to finish.
    reachable = true
    await pass(2)
    expect(await server().recoverStoreModelCopies(Date.now())).toEqual([requestId])
    expect(copy()).toBe(MODEL)
    expect(await repository.listOperations()).toEqual([])
  })

  it('gives up an upload that hangs, so another server takes it over', async () => {
    const { copied, finish } = await startSlowCopy(server())
    await pass(30)
    expect(await server().recoverStoreModelCopies(Date.now())).toEqual([])
    await pass(STALE_MODEL_COPY_MS / MINUTE + 1)
    expect(exception.mock.calls.map(([error]) => (error as Error).message)).toEqual(['a store model copy stopped because its upload hangs'])

    expect(await server().recoverStoreModelCopies(Date.now())).toEqual([requestId])
    finish()
    expect(await copied).toEqual([])
    expect(copy()).toBe(MODEL)
    expect(await repository.getRequest(requestId)).toMatchObject({ filePath: payload.destinationPath })
  })

  it.each([
    ['fails', () => void remote.files.delete(`/prints/${payload.destinationPath}`)],
    ['still lands', () => undefined],
  ])('leaves the file and the journal to the run that took the copy when its own upload then %s', async (_, otherServer) => {
    const { copied, finish } = await startSlowCopy(server())
    // Another server took the copy and is still to commit it.
    const [held] = await repository.listOperations()
    expect(await repository.claimOperation('copy', held!.updatedAt!, Date.now())).toBe(true)
    otherServer()
    finish()

    expect(await copied).toEqual([])
    expect(remote.removed).toEqual([])
    expect(await repository.listOperations()).toHaveLength(1)
    expect(exception).not.toHaveBeenCalled()
  })

  describe('once the copy that took over failed and a model was attached under the same name', () => {
    const ATTACHED = 'solid attached by hand'

    /** Writes the attached model's file, and commits it or leaves it pending. */
    async function attach(committed: boolean) {
      const attachment = {
        kind: 'attach' as const,
        uploadId: 'by-hand',
        ownerId: owner.id,
        requestId,
        partPath: 'uploads/by-hand.part',
        destinationPath: payload.destinationPath,
        fileName: payload.fileName,
      }
      await repository.createUploadSession('by-hand', owner.id, Date.now() + MINUTE, ATTACHED.length)
      await repository.beginUploadOperation('attach', attachment)
      remote.files.set(`/prints/${payload.destinationPath}`, Buffer.from(ATTACHED))
      if (!committed) return
      await repository.completeAttachOperation('attach', attachment)
      await repository.finishOperation('attach')
    }

    it.each([
      ['is still pending', false],
      ['is on the print', true],
    ])('keeps its file when the first writer wakes while it %s', async (_, committed) => {
      const { copied, finish } = await startSlowCopy(server())
      // The run that took the copy failed, so it dropped the file and the journal row.
      remote.files.delete(`/prints/${payload.destinationPath}`)
      await repository.abandonOperation('copy')
      const claim = repository.claimOperation.bind(repository)
      vi.spyOn(repository, 'claimOperation').mockImplementationOnce(async (...args) => {
        await attach(committed)
        return await claim(...args)
      })
      finish()

      expect(await copied).toEqual([])
      expect(remote.removed).toEqual([])
      expect(copy()).toBe(ATTACHED)
    })

    it('keeps its file when the copy’s row goes just as the copy finishes', async () => {
      const moved = repository.markOperationAssetsMoved.bind(repository)
      vi.spyOn(repository, 'markOperationAssetsMoved').mockImplementationOnce(async (id) => {
        await repository.abandonOperation('copy')
        await attach(false)
        await moved(id)
      })
      await repository.beginOperation('copy', payload, Date.now())

      expect(await server().copyStoreModels(await repository.listOperations())).toEqual([])
      expect(remote.removed).toEqual([])
      expect(copy()).toBe(ATTACHED)
    })
  })

  it('removes the copy of a print that got another model by the time it finishes', async () => {
    const moved = repository.markOperationAssetsMoved.bind(repository)
    vi.spyOn(repository, 'markOperationAssetsMoved').mockImplementationOnce(async (id) => {
      await repository.database
        .update(requests)
        .set({ fileName: 'other.stl', filePath: 'models/other.stl' })
        .where(eq(requests.id, requestId))
        .run()
      await moved(id)
    })
    await repository.beginOperation('copy', payload, Date.now())

    expect(await server().copyStoreModels(await repository.listOperations())).toEqual([])
    expect(exception).not.toHaveBeenCalled()
    expect(copy()).toBeUndefined()
    expect(await repository.listOperations()).toEqual([])
  })

  it('leaves a running copy alone when storage recovers in the same process', async () => {
    const service = server()
    const { copied, finish } = await startSlowCopy(service)

    await server().recoverOperations()
    expect(remote.removed).toEqual([])

    finish()
    expect(await copied).toEqual([requestId])
    expect(copy()).toBe(MODEL)
  })

  it('refuses an account deletion while a copy for one of its prints runs, and no longer once it ends', async () => {
    const { copied, finish } = await startSlowCopy(server())
    await expect(server().assertNoCopyRunning(owner.id)).rejects.toMatchObject({ status: 423 })

    finish()
    await copied
    await server().assertNoCopyRunning(owner.id)
    await server().removeOwnedRequests(owner.id)
    expect(await repository.listOperations()).toEqual([])
    expect(await repository.getRequest(requestId)).toBeUndefined()
    expect(copy()).toBeUndefined()
  })

  it.each([
    ['is stopped', 2],
    ['ends', 0],
  ])('ends a running copy once its account is being deleted, and leaves no file when its upload %s', async (_, minutes) => {
    const { copied, finish } = await startSlowCopy(server())

    await server().removeOwnedRequests(owner.id)
    expect(await repository.listOperations()).toEqual([])
    expect(await repository.getRequest(requestId)).toBeUndefined()

    // The request the upload had open puts the file back before its server learns the copy ended.
    remote.files.set(`/prints/${payload.destinationPath}`, Buffer.from(MODEL.slice(0, 4)))
    await pass(minutes)
    finish()
    expect(await copied).toEqual([])
    expect(remote.files.size).toBe(0)
    expect(exception).not.toHaveBeenCalled()
  })

  it('removes what a server that stopped left of a copy with the account', async () => {
    await repository.beginOperation('copy', payload, Date.now())
    remote.files.set(`/prints/${payload.destinationPath}`, Buffer.from(MODEL.slice(0, 4)))
    await pass(STALE_MODEL_COPY_MS / MINUTE + 1)

    await server().assertNoCopyRunning(owner.id)
    await server().removeOwnedRequests(owner.id)

    expect(remote.files.size).toBe(0)
    expect(await repository.listOperations()).toEqual([])
  })

  it('ends a copy that begins once the account’s journal was cleared', async () => {
    const queryRequests = repository.queryRequests.bind(repository)
    vi.spyOn(repository, 'queryRequests').mockImplementationOnce(async (...args) => {
      const found = await queryRequests(...args)
      await repository.beginOperation('copy', payload, Date.now())
      return found
    })

    await server().removeOwnedRequests(owner.id)

    expect(await repository.getRequest(requestId)).toBeUndefined()
    expect(await repository.listOperations()).toEqual([])
  })

  it('deletes the file of a copy that finished just as it held up the account’s deletion', async () => {
    const beginOperation = repository.beginOperation.bind(repository)
    vi.spyOn(repository, 'beginOperation').mockImplementation(async (...args) => {
      if (args[1].kind !== 'delete' || args[1].requestId !== requestId || (await repository.getRequest(requestId))?.filePath)
        return await beginOperation(...args)
      await beginOperation('copy', payload, Date.now())
      const refused = await beginOperation(...args).catch((error: unknown) => error)
      await server().copyStoreModels(await repository.listOperations())
      throw refused
    })

    await server().removeOwnedRequests(owner.id)

    expect(await repository.getRequest(requestId)).toBeUndefined()
    expect(remote.files.size).toBe(0)
  })

  it('reports nothing when a copy is ended just as it finishes', async () => {
    const moved = repository.markOperationAssetsMoved.bind(repository)
    vi.spyOn(repository, 'markOperationAssetsMoved').mockImplementationOnce(async (id) => {
      await server().removeOwnedRequests(owner.id)
      await moved(id)
    })
    await repository.beginOperation('copy', payload, Date.now())

    expect(await server().copyStoreModels(await repository.listOperations())).toEqual([])
    expect(remote.files.size).toBe(0)
    expect(exception).not.toHaveBeenCalled()
  })
})
