import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { BroadcastChannel } from 'node:worker_threads'
import postgres from 'postgres'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { LocalAssetStore } from '../../adapters/filesystem'
import { assetMissingError } from '../../adapters/missingFile'
import { createDatabase } from '../../db'
import { PostgreSQLBackend } from '../../db/backends/postgres'
import { DrizzleRepository } from '../../db/repository'
import { user } from '../../db/schema'
import type { AppEvent, EventBus, Telemetry } from '../../core/types'
import { exportBinaryStl, MeshTooLargeError, parseStl } from '../../core/mesh/stl'
import { thumbnailKey } from '../../core/assetKeys'
import {
  ASSET_GENERATION_MEMORY_MULTIPLIER,
  assetGenerationReservation,
  MAX_UPLOAD_BYTES,
  meshPassBytes,
  plateBuildReservation,
  platePassBytes,
  TESSELLATION_MESH_HEAP_MB,
} from '../../core/uploadLimits'
import {
  AssetGenerationQueue,
  AssetMemoryBusyError,
  MESH_MEMORY_WARNING_SLACK_BYTES,
  SLICED_WORKER_HEAP_MB,
  SourceTooLargeError,
  TessellationBusyError,
} from './queue'
import { MANAGED_STORAGE_QUOTA_BYTES, managedStorageRoom, QuotaAssetStore } from '../managedStorage'
import { STLQuestService } from '../../core/services'
import { UploadStaging } from '../../adapters/staging'
import { SlicedFileError } from '../../core/slicedPlate'
import { logger } from '../logger'
import { currentRequestId, withRequestContext } from '../requestContext'
import { slicedFileBomb, slicedPlateFile } from '../../../e2e/fixtures/slicedPlate'
import { denseThreeMf, gridObj, gridStl, looseStl, previewFormatMesh } from '../../../e2e/fixtures/denseMesh'
import type { MeshDemand } from '../../core/mesh/demand'
import { parseThreeMf } from '../../core/mesh/threeMf'
import { nextEstimateClaim } from '../../core/slicerEstimates'

const telemetry: Telemetry = { capture: async () => undefined, exception: async () => undefined }

const stepFixture = (name: string) => new Uint8Array(fs.readFileSync(new URL(`../../../e2e/fixtures/step/${name}`, import.meta.url)))

function triangleStl(width = 10, depth = 10, height = 0): Uint8Array {
  const positions = new Float32Array([0, 0, 0, width, 0, 0, 0, depth, height])
  return exportBinaryStl(positions, new Uint32Array([0, 1, 2]))
}

/** A closed mesh, so geometry analysis produces the volume a bounding box alone cannot. */
function sphereStl(radius: number, rings = 8, segments = 12): Uint8Array {
  const verts: number[] = []
  const point = (ring: number, segment: number) => {
    const phi = (ring / rings) * Math.PI
    const theta = (segment / segments) * 2 * Math.PI
    return [radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi)]
  }
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a = point(ring, segment)
      const b = point(ring + 1, segment)
      const c = point(ring + 1, segment + 1)
      const d = point(ring, segment + 1)
      verts.push(...a, ...b, ...c, ...a, ...c, ...d)
    }
  }
  const positions = new Float32Array(verts)
  const indices = new Uint32Array(positions.length / 3)
  for (let index = 0; index < indices.length; index++) indices[index] = index
  return exportBinaryStl(positions, indices)
}

describe('asset generation queue', () => {
  let root: string
  let repository: DrizzleRepository
  let assets: LocalAssetStore
  let events: EventBus
  let published: AppEvent[]
  let queue: AssetGenerationQueue

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-assets-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    await repository.database
      .insert(user)
      .values({
        id: 'owner',
        name: 'Owner',
        email: 'owner@example.com',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        role: 'requester',
      })
      .run()
    assets = new LocalAssetStore(root)
    await assets.initialize()
    published = []
    events = { publish: (event) => published.push(event) }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry)
  })

  afterEach(async () => {
    await repository.close()
    await fs.promises.rm(root, { recursive: true })
  })

  async function requestWithFile(file: Uint8Array = triangleStl(), fileName = 'model.stl') {
    const filePath = `todo/${crypto.randomUUID()}.${fileName.split('.').pop()}`
    await assets.write(filePath, file)
    return await repository.createRequest({
      name: 'Model',
      fileName,
      filePath,
      quantity: 1,
      ownerUserId: 'owner',
      requestedPrintType: 'resin',
    })
  }

  it('generates a thumbnail and publishes an update', async () => {
    const id = await requestWithFile()
    await queue.enqueue(id)
    await queue.idle()
    const request = (await repository.getRequest(id))!
    expect(request.thumbnailPath).toMatch(/^thumbnails\/.*\.png$/)
    expect(await assets.exists(request.thumbnailPath!)).toBe(true)
    expect(published).toContain('request.updated')
    expect(await repository.requestsNeedingAssets()).toHaveLength(0)
  })

  it('settles a worker that exceeds its deadline', async () => {
    const worker = path.join(root, 'waiting-worker.mjs')
    await fs.promises.writeFile(worker, 'setInterval(() => {}, 1000)')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker, timeoutMs: 50 } })
    const id = await requestWithFile()
    await queue.enqueue(id)
    await queue.idle()
    expect((await repository.assetGenerationJobs(id)).map((job) => job.error)).toContain('model processing exceeded the time limit')
  })

  it('converts a stored model into a plate object', async () => {
    const xmlPath = path.join(root, 'plate.model')
    await assets.write('todo/plate.stl', triangleStl(10, 4))
    expect(await queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, xmlPath)).toEqual({ width: 10, depth: 4 })
  })

  it('writes the plate object it converts', async () => {
    const xmlPath = path.join(root, 'plate.model')
    await assets.write('todo/plate.stl', triangleStl(10, 4))
    await queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, xmlPath)
    expect(await fs.promises.readFile(xmlPath, 'utf8')).toMatch(/^<object id="1" name="SQ-1 plate.stl".*<\/object>$/)
  })

  it('fails a plate object whose worker exceeds its deadline', async () => {
    const worker = path.join(root, 'waiting-worker.mjs')
    await fs.promises.writeFile(worker, 'setInterval(() => {}, 1000)')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker, timeoutMs: 50 } })
    await assets.write('todo/plate.stl', triangleStl())
    await expect(
      queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, path.join(root, 'plate.model')),
    ).rejects.toThrow('model processing exceeded the time limit')
  })

  it('reads a sliced file', async () => {
    const plates = await queue.readSlicedFile(slicedPlateFile({ objects: [{ id: '1', name: 'Hull.stl', extrusionMm: 100 }] }))
    expect(plates.map(({ objects }) => objects.map(({ name }) => name))).toEqual([['Hull.stl']])
  })

  it('logs a sliced file it cannot read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const bomb = slicedFileBomb([{ name: 'Metadata/plate_1.gcode', text: 'G1 E1\n'.repeat(1 << 18), repeats: 1024 }])
    await queue.readSlicedFile(bomb).catch(() => undefined)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sliced_file_unreadable' }), 'sliced file unreadable')
  })

  it('fails a sliced file whose worker exceeds its deadline as unreadable', async () => {
    const worker = path.join(root, 'waiting-worker.mjs')
    await fs.promises.writeFile(worker, 'setInterval(() => {}, 1000)')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker, timeoutMs: 50 } })
    await expect(queue.readSlicedFile(new Uint8Array(8))).rejects.toBeInstanceOf(SlicedFileError)
  })

  it('fails a sliced file whose worker crashes as unreadable', async () => {
    const worker = path.join(root, 'crashing-worker.mjs')
    await fs.promises.writeFile(worker, 'throw new RangeError("Maximum call stack size exceeded")')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
    await expect(queue.readSlicedFile(new Uint8Array(8))).rejects.toBeInstanceOf(SlicedFileError)
  })

  it('logs a sliced file whose worker crashes', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const worker = path.join(root, 'crashing-worker.mjs')
    await fs.promises.writeFile(worker, 'process.exit(1)')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
    await queue.readSlicedFile(new Uint8Array(8)).catch(() => undefined)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sliced_file_unreadable' }), 'sliced file unreadable')
  })

  it('caps the heap of a sliced file worker', async () => {
    const worker = path.join(root, 'limits-worker.mjs')
    await fs.promises.writeFile(
      worker,
      `import { parentPort, resourceLimits } from 'node:worker_threads'
      parentPort.postMessage({ ok: true, stage: 'complete', plates: [resourceLimits.maxOldGenerationSizeMb] })`,
    )
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
    expect(await queue.readSlicedFile(new Uint8Array(8))).toEqual([SLICED_WORKER_HEAP_MB])
  })

  it('fails a sliced file whose worker runs out of memory as unreadable', async () => {
    const worker = path.join(root, 'hungry-worker.mjs')
    await fs.promises.writeFile(worker, 'const held = []; for (;;) held.push(new Array(1 << 16).fill({}))')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
    await expect(queue.readSlicedFile(new Uint8Array(8))).rejects.toBeInstanceOf(SlicedFileError)
  })

  it('regenerates every asset after the model is replaced', async () => {
    const staging = new UploadStaging(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-assets-staging-')))
    await staging.initialize()
    const service = new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined })
    const id = await requestWithFile(sphereStl(20))
    await queue.enqueue(id)
    await queue.idle()
    const before = (await repository.getRequest(id))!
    expect(before.modelVolumeMm3).toBeGreaterThan(0)

    const uploadId = 'replacement-upload-id'
    const part = staging.uploadPart(uploadId)
    await fs.promises.writeFile(part, sphereStl(40))
    await repository.createUploadSession(uploadId, 'owner', Date.now() + 60_000, 3)
    await service.attachModel(uploadId, part, id, 'replacement.stl', {
      id: 'owner',
      email: 'owner@example.com',
      name: 'Owner',
      role: 'admin',
    })
    await queue.enqueue(id)
    await queue.idle()

    const after = (await repository.getRequest(id))!
    expect(after.fileName).toBe('replacement.stl')
    expect(after.modelVolumeMm3).toBeGreaterThan(before.modelVolumeMm3! * 2)
    expect(after.thumbnailPath).not.toBe(before.thumbnailPath)
    expect(await assets.exists(after.thumbnailPath!)).toBe(true)
    expect(await assets.exists(before.thumbnailPath!)).toBe(false)
    expect(await repository.requestsNeedingAssets()).toHaveLength(0)
  })

  it('settles geometry analysis when mesh volume is unavailable', async () => {
    const id = await requestWithFile()
    await queue.enqueue(id)
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', status: 'skipped', error: expect.stringContaining('volume') }),
    )
    expect(await repository.assetGenerationCandidates(undefined, 100)).toEqual([])
  })

  it('fails truncated STL input without reporting it to error tracking', async () => {
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(repository, assets, events, { capture: async () => undefined, exception })
    const whole = triangleStl()
    const id = await requestWithFile(whole.slice(0, whole.length - 25))

    await queue.enqueue(id)
    await queue.idle()

    expect(exception).not.toHaveBeenCalled()
    const jobs = await repository.assetGenerationJobs(id)
    expect(jobs.length).toBeGreaterThan(0)
    expect(jobs.every((job) => job.status === 'failed')).toBe(true)
  })

  it('stores the mesh it tessellates from a STEP model beside the original', async () => {
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'Bracket.step')
    await queue.enqueue(id)
    await queue.idle()

    const request = (await repository.getRequest(id))!
    expect(request).toMatchObject({ modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 }, hasThumbnail: true })
    expect(request.meshPath).toMatch(/^meshes\/.*\.stl$/)
    const mesh = new Uint8Array(await new Response((await assets.read(request.meshPath!)).stream).arrayBuffer())
    expect(parseStl(mesh).length).toBeGreaterThan(0)
    expect(await assets.exists(request.filePath!)).toBe(true)
    expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'geometry', status: 'ready' }))
  })

  it('counts the mesh tessellated from a STEP model against managed storage', async () => {
    const usage = {
      reconcileManagedStorageUsage: vi.fn(),
      reserveManagedAssetBytes: vi.fn().mockResolvedValue(true),
      finishManagedAssetReservation: vi.fn().mockResolvedValue(undefined),
      beginManagedUploadFinalize: vi.fn(),
      finishManagedUploadFinalize: vi.fn(),
    }
    queue = new AssetGenerationQueue(repository, new QuotaAssetStore(assets, 'workspace-id', usage), events, telemetry)
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'Bracket.step')
    await queue.enqueue(id)
    await queue.idle()

    const meshBytes = (await assets.stat((await repository.getRequest(id))!.meshPath!))!.size
    expect(usage.finishManagedAssetReservation).toHaveBeenCalledWith(meshBytes, meshBytes)
  })

  it('fails a corrupt STEP model on its request and goes on to the next model', async () => {
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(repository, assets, events, { capture: async () => undefined, exception })
    const corrupt = await requestWithFile(stepFixture('cube-with-hole.step').slice(0, 9_000), 'broken.step')
    const next = await requestWithFile()

    await queue.enqueue(corrupt)
    await queue.enqueue(next)
    await queue.idle()

    expect(exception).not.toHaveBeenCalled()
    expect(await repository.assetGenerationJobs(corrupt)).toEqual([
      expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'permanent', error: expect.stringContaining('STEP') }),
      expect.objectContaining({ stage: 'preview', status: 'failed', failureKind: 'permanent' }),
      expect.objectContaining({ stage: 'thumbnail', status: 'failed', failureKind: 'permanent' }),
    ])
    expect((await repository.getRequest(corrupt))!.meshPath).toBeUndefined()
    expect((await repository.getRequest(next))!.hasThumbnail).toBe(true)
  })

  it('reserves more of the memory budget for a STEP model than for a mesh of the same size', async () => {
    const step = stepFixture('cube-with-hole.step')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: step.byteLength * 8 })
    const stepId = await requestWithFile(step, 'model.step')
    // About the STEP file's size: 384 triangles.
    const meshId = await requestWithFile(sphereStl(20, 16, 12))

    await queue.enqueue(stepId)
    await queue.enqueue(meshId)
    await queue.idle()

    expect(await repository.assetGenerationJobs(stepId)).toContainEqual(
      expect.objectContaining({
        stage: 'geometry',
        status: 'failed',
        failureKind: 'too_large',
        error: expect.stringContaining('generation limit'),
      }),
    )
    expect((await repository.getRequest(meshId))!.hasThumbnail).toBe(true)
  })

  it('converts one STEP model at a time while the budget is under the tessellator’s heap', async () => {
    const step = stepFixture('cube-with-hole.step')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { concurrency: 2, sourceByteBudget: 1024 * 1024 * 1024 })
    const first = await requestWithFile(step, 'first.step')
    const second = await requestWithFile(step, 'second.step')

    await queue.enqueue(first)
    await queue.enqueue(second)
    await queue.idle()

    const geometry = async (id: string) => (await repository.assetGenerationJobs(id)).find((job) => job.stage === 'geometry')!
    const [one, two] = [await geometry(first), await geometry(second)]
    // Each reserves the whole budget, so the second starts only once the first has finished.
    expect([one.status, two.status]).toEqual(['ready', 'ready'])
    const [earlier, later] = one.startedAt! <= two.startedAt! ? [one, two] : [two, one]
    expect(later.startedAt).toBeGreaterThanOrEqual(earlier.finishedAt!)
    expect((await repository.getRequest(second))!.meshPath).toBeTruthy()
  })

  /** Holds the whole source budget with a measurement whose read waits, so the next job waits for the budget. */
  function holdSourceBudget(budget: number) {
    const size = Math.floor(budget / ASSET_GENERATION_MEMORY_MULTIPLIER)
    let finishRead!: () => void
    const read = new Promise<Uint8Array>((resolve) => (finishRead = () => resolve(triangleStl())))
    const measuring = queue.measureModel('hold.stl', size, async () => await read)
    return async () => {
      finishRead()
      await measuring
    }
  }

  /**
   * Holds back every timer set for `ms` until the test fires them, leaving all other timers to run on the real clock,
   * so a test controls when a quote's wait runs out without racing it.
   */
  function holdBackTimers(ms: number) {
    const held = new Map<ReturnType<typeof setTimeout>, () => void>()
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, delay?: number, ...args: unknown[]) => {
      if (delay !== ms) return realSetTimeout(handler, delay, ...args)
      const handle = realSetTimeout(() => undefined, 2 ** 31 - 1)
      held.set(handle, handler)
      return handle
    }) as typeof setTimeout)
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle?: ReturnType<typeof setTimeout>) => {
      if (handle) held.delete(handle)
      realClearTimeout(handle)
    }) as typeof clearTimeout)
    onTestFinished(() => {
      set.mockRestore()
      clear.mockRestore()
      for (const handle of held.keys()) realClearTimeout(handle)
    })
    return {
      /** How many held timers are still set, so a test can wait for work to start its wait. */
      waiting: () => held.size,
      /** Runs out every held timer that is still set. */
      fire() {
        expect(held.size).toBeGreaterThan(0)
        for (const [handle, handler] of [...held]) {
          held.delete(handle)
          realClearTimeout(handle)
          handler()
        }
      },
    }
  }

  /** Replaces a request's model through the service, as an owner's upload does. */
  async function replaceModel(id: string, file: Uint8Array, fileName: string) {
    const staging = new UploadStaging(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-assets-staging-')))
    await staging.initialize()
    const service = new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined })
    const uploadId = crypto.randomUUID()
    const part = staging.uploadPart(uploadId)
    await fs.promises.writeFile(part, file)
    await repository.createUploadSession(uploadId, 'owner', Date.now() + 60_000, 3)
    await service.attachModel(uploadId, part, id, fileName, { id: 'owner', email: 'owner@example.com', name: 'Owner', role: 'admin' })
  }

  it('reserves again for a model replaced by a STEP file while its job waited', async () => {
    const step = stepFixture('cube-with-hole.step')
    // The STL fits this budget; the STEP file is one byte over the share a STEP model may take of it.
    const budget = step.byteLength * 64 - 1
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
    const id = await requestWithFile()

    // The STL job waits for the budget, and the owner replaces the model with a STEP file meanwhile.
    const release = holdSourceBudget(budget)
    await queue.enqueue(id)
    await replaceModel(id, step, 'swapped.step')
    await release()
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'too_large' }),
    )
    expect((await repository.getRequest(id))!.meshPath).toBeUndefined()
  })

  it('reserves again for a STEP model replaced by a larger one of the same name while its job waited', async () => {
    const step = stepFixture('cube-with-hole.step')
    // The full file is one byte over the share a STEP model may take of this budget; its first kilobyte is well under.
    const budget = step.byteLength * 64 - 1
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
    const id = await requestWithFile()
    await replaceModel(id, step.slice(0, 1_000), 'bracket.step')

    // A replacement of the same name is stored at the same path, so only its size tells the job it changed.
    const release = holdSourceBudget(budget)
    await queue.enqueue(id)
    await replaceModel(id, step, 'bracket.step')
    await release()
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'too_large' }),
    )
    expect((await repository.getRequest(id))!.meshPath).toBeUndefined()
  })

  it('fails a model over its share of the budget without waiting for the budget', async () => {
    const step = stepFixture('cube-with-hole.step')
    const budget = step.byteLength * 64 - 1
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
    const id = await requestWithFile(step, 'bracket.step')

    const release = holdSourceBudget(budget)
    await queue.enqueue(id)
    await vi.waitFor(async () =>
      expect(await repository.assetGenerationJobs(id)).toContainEqual(
        expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'too_large' }),
      ),
    )
    await release()
    await queue.idle()
  })

  it('converts a model that outgrew its reservation only once it holds what the larger model needs', async () => {
    const step = stepFixture('cube-with-hole.step')
    // Under the tessellator's heap, so a STEP model reserves the whole budget, and well over what the STL needs.
    const budget = 64 * 1024 * 1024
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
    const id = await requestWithFile()

    // The STL job waits behind a whole-budget hold, and the owner replaces the model with a STEP file meanwhile.
    const releaseFirst = holdSourceBudget(budget)
    await queue.enqueue(id)
    await replaceModel(id, step, 'swapped.step')
    // A small measurement queues for the budget behind the job.
    let finishSecond!: () => void
    let secondHeld!: () => void
    const secondHolding = new Promise<void>((resolve) => (secondHeld = resolve))
    const secondRead = new Promise<Uint8Array>((resolve) => (finishSecond = () => resolve(triangleStl())))
    const second = queue.measureModel('second.stl', 1_000, async () => {
      secondHeld()
      return await secondRead
    })
    await releaseFirst()

    // The job's STL reservation does not cover the STEP file, so it measures again and waits for the whole budget.
    await secondHolding
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'geometry', status: 'pending' }))
    finishSecond()
    await second
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'geometry', status: 'ready' }))
    expect((await repository.getRequest(id))!.meshPath).toMatch(/^meshes\//)
  })

  it('converts a model replaced while its pass ran, and never records the old model’s assets for it', async () => {
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')
    const originalRead = assets.read.bind(assets)
    let replaced!: () => void
    const replacing = new Promise<void>((resolve) => (replaced = resolve))
    let reading!: () => void
    const passReading = new Promise<void>((resolve) => (reading = resolve))
    const read = vi.spyOn(assets, 'read').mockImplementationOnce(async (key) => {
      const asset = await originalRead(key)
      reading()
      await replacing
      return asset
    })

    await queue.enqueue(id)
    await passReading
    await replaceModel(id, stepFixture('assembly.step'), 'assembly.step')
    await queue.enqueue(id)
    replaced()

    await vi.waitFor(
      async () => expect((await repository.getRequest(id))!.modelDimensions).toEqual({ widthMm: 40, depthMm: 40, heightMm: 15 }),
      { timeout: 30_000 },
    )
    await queue.idle()
    const request = (await repository.getRequest(id))!
    expect(request.meshPath).toMatch(/assembly/)
    expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'geometry', status: 'ready' }))
    read.mockRestore()
  }, 30_000)

  it('leaves no files behind from a pass over a model replaced under another name while it ran', async () => {
    const id = await requestWithFile(sphereStl(10))
    const oldModel = (await repository.getRequest(id))!.filePath!
    const originalRead = assets.read.bind(assets)
    let replaced!: () => void
    const replacing = new Promise<void>((resolve) => (replaced = resolve))
    let reading!: () => void
    const passReading = new Promise<void>((resolve) => (reading = resolve))
    const read = vi.spyOn(assets, 'read').mockImplementationOnce(async (key) => {
      const asset = await originalRead(key)
      reading()
      await replacing
      return asset
    })

    await queue.enqueue(id)
    await passReading
    await replaceModel(id, sphereStl(20), 'replacement.stl')
    replaced()
    await queue.idle()
    read.mockRestore()

    // The pass wrote the old model's thumbnail and preview after the replacement cleared them, and recorded neither.
    expect(await assets.exists(thumbnailKey(oldModel, 'image/png'))).toBe(false)
    expect(await assets.exists(assets.previewPath(oldModel))).toBe(false)
    expect(await repository.getRequest(id)).toMatchObject({ thumbnailPath: undefined, previewPath: undefined })
  })

  it('keeps no dimensions from the old model when the model replaced while its pass ran fails to convert', async () => {
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')
    const originalRead = assets.read.bind(assets)
    let replaced!: () => void
    const replacing = new Promise<void>((resolve) => (replaced = resolve))
    let reading!: () => void
    const passReading = new Promise<void>((resolve) => (reading = resolve))
    const read = vi.spyOn(assets, 'read').mockImplementationOnce(async (key) => {
      const asset = await originalRead(key)
      reading()
      await replacing
      return asset
    })

    await queue.enqueue(id)
    await passReading
    await replaceModel(id, stepFixture('cube-with-hole.step').slice(0, 9_000), 'broken.step')
    await queue.enqueue(id)
    replaced()
    await vi.waitFor(
      async () =>
        expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'geometry', status: 'failed' })),
      { timeout: 30_000 },
    )
    await queue.idle()

    // The old pass finished converting the old model after the replacement, but the request describes only the new one.
    const request = (await repository.getRequest(id))!
    expect(request.fileName).toBe('broken.step')
    expect(request.modelDimensions).toBeUndefined()
    expect(request.modelVolumeMm3).toBeUndefined()
    read.mockRestore()
  }, 30_000)

  it('converts a model replaced while its pass ran under another replica’s work lock too', async () => {
    const locker = { newLock: () => ({ lock: vi.fn(), tryLock: vi.fn(async () => true), unlock: vi.fn() }) }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workLocker: locker })
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')
    const originalRead = assets.read.bind(assets)
    let replaced!: () => void
    const replacing = new Promise<void>((resolve) => (replaced = resolve))
    let reading!: () => void
    const passReading = new Promise<void>((resolve) => (reading = resolve))
    const read = vi.spyOn(assets, 'read').mockImplementationOnce(async (key) => {
      const asset = await originalRead(key)
      reading()
      await replacing
      return asset
    })

    await queue.enqueue(id)
    await passReading
    await replaceModel(id, stepFixture('assembly.step'), 'assembly.step')
    await queue.enqueue(id)
    replaced()

    await vi.waitFor(async () => expect((await repository.getRequest(id))!.meshPath).toMatch(/assembly/), { timeout: 30_000 })
    await queue.idle()
    read.mockRestore()
  }, 30_000)

  it('runs a print queued again while a pass skipped it for a storage change', async () => {
    let checking!: () => void
    const checked = new Promise<void>((resolve) => (checking = resolve))
    let answer!: (current: boolean) => void
    let first = true
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      currentStorage: async () => {
        if (!first) return true
        first = false
        checking()
        return await new Promise<boolean>((resolve) => (answer = resolve))
      },
    })
    await queue.idle()
    const id = await requestWithFile()

    await queue.enqueue(id)
    await checked
    await queue.enqueue(id)
    answer(false)

    await vi.waitFor(async () => expect((await repository.getRequest(id))!.hasThumbnail).toBe(true))
    await queue.idle()
  })

  it('forgets a request to run again when the pass it waited on failed to schedule, so the next pass runs once', async () => {
    let checking!: () => void
    const checked = new Promise<void>((resolve) => (checking = resolve))
    let fail!: (error: Error) => void
    let first = true
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      currentStorage: async () => {
        if (!first) return true
        first = false
        checking()
        return await new Promise<boolean>((_resolve, reject) => (fail = reject))
      },
    })
    await queue.idle()
    const id = await requestWithFile()
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await queue.enqueue(id)
    await checked
    await queue.enqueue(id)
    fail(new Error('storage lookup failed'))
    await queue.idle()
    const stat = vi.spyOn(assets, 'stat')
    await queue.enqueue(id)
    await vi.waitFor(async () => expect((await repository.getRequest(id))!.hasThumbnail).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 100))
    await queue.idle()

    expect(stat).toHaveBeenCalledTimes(1)
    stat.mockRestore()
    error.mockRestore()
  })

  it('tries a print queued again while another replica held its work lock', async () => {
    let locking!: () => void
    const locked = new Promise<void>((resolve) => (locking = resolve))
    let answer!: (acquired: boolean) => void
    let first = true
    const locker = {
      newLock: () => ({
        lock: vi.fn(),
        tryLock: vi.fn(async () => {
          if (!first) return true
          first = false
          locking()
          return await new Promise<boolean>((resolve) => (answer = resolve))
        }),
        unlock: vi.fn(),
      }),
    }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workLocker: locker })
    await queue.idle()
    const id = await requestWithFile()

    await queue.enqueue(id)
    await locked
    await queue.enqueue(id)
    answer(false)

    await vi.waitFor(async () => expect((await repository.getRequest(id))!.hasThumbnail).toBe(true))
    await queue.idle()
  })

  it('reads a model whose size it could not look up against the whole budget, and fails one over the limit as too large', async () => {
    const file = triangleStl()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: file.byteLength * 2 })
    const id = await requestWithFile(file)
    const stat = vi.spyOn(assets, 'stat').mockRejectedValue(new Error('stat unavailable'))

    await queue.enqueue(id)
    await queue.idle()
    stat.mockRestore()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'too_large' }),
    )
  })

  it('names the limit a model is over in its failure and its log', async () => {
    const file = triangleStl()
    const limit = Math.floor((file.byteLength * 2) / ASSET_GENERATION_MEMORY_MULTIPLIER)
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: file.byteLength * 2 })
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const id = await requestWithFile(file)

    await queue.enqueue(id)
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', error: `asset source is ${file.byteLength} bytes; generation limit is ${limit} bytes` }),
    )
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'asset_generation_source_too_large', source_bytes: file.byteLength, max_source_bytes: limit }),
      'asset source exceeds generation memory budget',
    )
    warn.mockRestore()
  })

  it('refuses a plate object over the source limit before reading it, and stops reading one whose size it could not look up', async () => {
    const file = triangleStl()
    await assets.write('todo/plate.stl', file)
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: file.byteLength * 2 })
    const read = vi.spyOn(assets, 'read')
    const xmlPath = path.join(root, 'plate.model')

    await expect(queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, xmlPath)).rejects.toBeInstanceOf(
      SourceTooLargeError,
    )
    expect(read).not.toHaveBeenCalled()

    const stat = vi.spyOn(assets, 'stat').mockResolvedValue(undefined)
    await expect(queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, xmlPath)).rejects.toBeInstanceOf(
      SourceTooLargeError,
    )
    stat.mockRestore()
  })

  it('reads a STEP model in a lane of its own while a mesh holds the workspace’s queue', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { concurrency: 1 })
    const blocker = await requestWithFile()
    const stepId = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')
    const meshId = await requestWithFile()
    const paths = new Map([
      [(await repository.getRequest(stepId))!.filePath, 'step'],
      [(await repository.getRequest(meshId))!.filePath, 'mesh'],
    ])
    const blockerPath = (await repository.getRequest(blocker))!.filePath
    const originalRead = assets.read.bind(assets)
    const reads: string[] = []
    let releaseBlocker!: () => void
    const blockerReleased = new Promise<void>((resolve) => (releaseBlocker = resolve))
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      if (key === blockerPath) await blockerReleased
      else if (paths.has(key)) reads.push(paths.get(key)!)
      return originalRead(key)
    })

    await queue.enqueue(blocker)
    await queue.enqueue(stepId)
    await queue.enqueue(meshId)
    // The queue runs one model at a time, so the mesh waits for the blocker, but the STEP model doesn't.
    await vi.waitFor(() => expect(reads).toEqual(['step']))
    releaseBlocker()
    await queue.idle()

    expect(reads).toEqual(['step', 'mesh'])
  })

  it('fails a STEP model the worker cannot tessellate in time as too large, not unreadable', async () => {
    const worker = path.join(root, 'waiting-worker.mjs')
    await fs.promises.writeFile(worker, 'setInterval(() => {}, 1000)')
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker, timeoutMs: 50 } })
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')
    await queue.enqueue(id)
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({
        stage: 'geometry',
        status: 'failed',
        failureKind: 'too_large',
        error: 'model processing exceeded the time limit',
      }),
    )
  })

  it('fails a model the worker finds too complex as too large', async () => {
    const worker = path.join(root, 'too-large-worker.mjs')
    await fs.promises.writeFile(
      worker,
      "import { parentPort } from 'node:worker_threads'\nparentPort.postMessage({ ok: false, message: 'too many triangles', invalidMesh: true, meshTooLarge: true })\n",
    )
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')
    await queue.enqueue(id)
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'too_large', error: 'too many triangles' }),
    )
  })

  it('caps the heap of a STEP conversion’s worker at the room its reservation holds for the mesh', async () => {
    const worker = path.join(root, 'limits-worker.mjs')
    await fs.promises.writeFile(
      worker,
      `import { parentPort, resourceLimits } from 'node:worker_threads'
      parentPort.postMessage({ ok: true, stage: 'complete', modelDimensions: { widthMm: resourceLimits.maxOldGenerationSizeMb, depthMm: 0, heightMm: 0 } })`,
    )
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
    const step = stepFixture('cube-with-hole.step')

    const measured = await queue.measureModel('Bracket.step', step.byteLength, async () => step.slice())

    expect(measured.modelDimensions.widthMm).toBe(TESSELLATION_MESH_HEAP_MB)
  })

  it('fails a STEP model whose mesh outgrows its worker’s heap as too large, not as a server fault', async () => {
    const worker = path.join(root, 'hungry-worker.mjs')
    await fs.promises.writeFile(worker, 'const held = []; for (;;) held.push(new Array(1 << 16).fill(0.5))')
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(repository, assets, events, { ...telemetry, exception }, { workerConfig: { path: worker } })
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'bracket.step')

    await queue.enqueue(id)
    await queue.idle()

    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({
        stage: 'geometry',
        status: 'failed',
        failureKind: 'too_large',
        error: 'STEP model’s mesh needs more memory than a conversion may use',
      }),
    )
    expect(exception).not.toHaveBeenCalled()
  })

  it('logs the memory a STEP conversion held beside what it reserved', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined)
    onTestFinished(() => info.mockRestore())
    const step = stepFixture('cube-with-hole.step')
    const id = await requestWithFile(step, 'bracket.step')

    await queue.enqueue(id)
    await queue.idle()

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'asset_step_memory',
        triangles: expect.any(Number),
        converter_heap_bytes: expect.any(Number),
        js_heap_bytes: expect.any(Number),
        peak_bytes: expect.any(Number),
        reserved_bytes: assetGenerationReservation('bracket.step', step.byteLength),
      }),
      'STEP conversion memory',
    )
  })

  it('warns when a STEP conversion held more memory than it reserved, so a reservation that falls short shows up', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    onTestFinished(() => warn.mockRestore())
    const worker = path.join(root, 'heavy-worker.mjs')
    const step = stepFixture('cube-with-hole.step')
    const peakBytes = assetGenerationReservation('Bracket.step', step.byteLength, false) + 1
    await fs.promises.writeFile(
      worker,
      `import { parentPort } from 'node:worker_threads'
      parentPort.postMessage({ ok: true, stage: 'complete', modelDimensions: { widthMm: 1, depthMm: 1, heightMm: 1 }, tessellation: { triangles: 1, converterHeapBytes: 1, jsHeapBytes: 1, peakBytes: ${peakBytes} } })`,
    )
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })

    await queue.measureModel('Bracket.step', step.byteLength, async () => step.slice())

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'asset_step_memory_over_reservation',
        peak_bytes: peakBytes,
        reserved_bytes: assetGenerationReservation('Bracket.step', step.byteLength, false),
      }),
      'STEP conversion held more memory than it reserved',
    )
  })

  it('logs what a mesh pass reserved, with its peak unknown when it ran on the main thread, and no warning', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined)
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    onTestFinished(() => {
      info.mockRestore()
      warn.mockRestore()
    })
    const file = triangleStl()
    const id = await requestWithFile(file, 'part.stl')

    await queue.enqueue(id)
    await queue.idle()

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'asset_mesh_memory',
        triangles: 1,
        peak_bytes: null,
        reserved_bytes: assetGenerationReservation('part.stl', file.byteLength),
      }),
      'mesh asset pass memory',
    )
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'asset_mesh_memory_over_reservation' }), expect.anything())
  })

  it('warns when a mesh pass held more than its reservation and the slack, so a reservation that falls short shows up', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined)
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    onTestFinished(() => {
      info.mockRestore()
      warn.mockRestore()
    })
    const file = triangleStl()
    const reserved = assetGenerationReservation('part.stl', file.byteLength, false)
    const measure = async (peakBytes: number) => {
      const worker = path.join(root, `mesh-worker-${peakBytes}.mjs`)
      await fs.promises.writeFile(
        worker,
        `import { parentPort } from 'node:worker_threads'
        parentPort.postMessage({ ok: true, stage: 'complete', modelDimensions: { widthMm: 1, depthMm: 1, heightMm: 1 }, meshMemory: { triangles: 1, peakBytes: ${peakBytes} } })`,
      )
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })
      await queue.measureModel('part.stl', file.byteLength, async () => file.slice())
    }

    await measure(reserved + MESH_MEMORY_WARNING_SLACK_BYTES)
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ event: 'asset_mesh_memory' }), 'mesh asset pass memory')
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'asset_mesh_memory_over_reservation' }), expect.anything())

    await measure(reserved + MESH_MEMORY_WARNING_SLACK_BYTES + 1)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'asset_mesh_memory_over_reservation',
        triangles: 1,
        peak_bytes: reserved + MESH_MEMORY_WARNING_SLACK_BYTES + 1,
        reserved_bytes: reserved,
      }),
      'mesh asset pass held more memory than it reserved',
    )
  })

  describe('a mesh denser than its size reserves', () => {
    const dense = [
      ['a 3MF placing its grid many times', 'dense.3mf', () => denseThreeMf(40, 160), 3200 * 160],
      ['a .stl holding the preview format', 'model.stl', () => previewFormatMesh(460), 460 * 460 * 2],
    ] as const

    function spyLogs() {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined)
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
      onTestFinished(() => {
        info.mockRestore()
        warn.mockRestore()
      })
      // The memory events' fields other than the event are counts.
      const logged = (event: string) =>
        info.mock.calls
          .map(([fields]) => fields as unknown as Record<string, unknown>)
          .filter((fields) => fields.event === event) as Record<string, number>[]
      return { logged, warn }
    }

    it.each(dense)(
      'reserves again for %s, holding what its triangles need, and draws its thumbnail once',
      async (_, name, make, triangles) => {
        const { logged } = spyLogs()
        const file = await make()
        const id = await requestWithFile(file, name)
        const write = vi.spyOn(assets, 'write')
        onTestFinished(() => write.mockRestore())

        await queue.enqueue(id)
        await queue.idle()

        const again = logged('asset_mesh_memory_reserving_again')
        expect(again.length).toBeGreaterThan(0)
        expect(again[0].reserved_bytes).toBe(assetGenerationReservation(name, file.byteLength))
        for (const [index, round] of again.entries()) {
          expect(round.needed_bytes).toBeGreaterThan(round.reserved_bytes)
          if (index) expect(round.reserved_bytes).toBe(again[index - 1].needed_bytes)
        }
        expect(again.at(-1)!.triangles).toBe(triangles)
        expect(logged('asset_mesh_memory')).toStrictEqual([
          expect.objectContaining({ triangles, reserved_bytes: again.at(-1)!.needed_bytes }),
        ])
        for (const job of await repository.assetGenerationJobs(id)) expect(job).toMatchObject({ status: 'ready' })
        const { filePath } = (await repository.getRequest(id))!
        expect(write.mock.calls.filter(([key]) => key === thumbnailKey(filePath!, 'image/png'))).toHaveLength(1)
      },
    )

    it.each(dense)('fails %s whose triangles need more than the whole budget as too large', async (_, name, make, triangles) => {
      const { warn } = spyLogs()
      const file = await make()
      // A budget its size fits, short of what its triangles hold even without a preview.
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
        sourceByteBudget: meshPassBytes(file.byteLength, { triangles, bytes: 0 }, { thumbnail: true, preview: false }) - 1,
      })
      const id = await requestWithFile(file, name)

      await queue.enqueue(id)
      await queue.idle()

      const jobs = await repository.assetGenerationJobs(id)
      expect(jobs).toHaveLength(3)
      for (const job of jobs)
        expect(job).toMatchObject({
          status: 'failed',
          failureKind: 'too_large',
          error: expect.stringMatching(/^model(’s \d+ triangles need| needs) \d+ MiB, more than the \d+ MiB asset memory budget$/),
        })
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'asset_generation_mesh_too_large' }),
        'model too complex to process',
      )
    })

    it.each(dense)(
      'fails only the preview of %s when the preview alone takes it over the whole budget',
      async (_, name, make, triangles) => {
        const { logged } = spyLogs()
        const file = await make()
        // A budget that holds the model's own pass, but not its preview's too.
        const budget = meshPassBytes(file.byteLength, { triangles, bytes: 0 }, { thumbnail: true, preview: true }) - 1
        queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
        const id = await requestWithFile(file, name)

        await queue.enqueue(id)
        await queue.idle()

        const jobs = await repository.assetGenerationJobs(id)
        expect(jobs).toContainEqual(
          expect.objectContaining({
            stage: 'preview',
            status: 'failed',
            failureKind: 'too_large',
            error: expect.stringMatching(
              new RegExp(`^a preview of the model’s ${triangles} triangles needs \\d+ MiB, more than the \\d+ MiB`),
            ),
          }),
        )
        expect(jobs.filter((job) => job.stage !== 'preview')).toStrictEqual([
          expect.objectContaining({ status: 'ready' }),
          expect.objectContaining({ status: 'ready' }),
        ])
        expect(logged('asset_mesh_memory_reserving_again').at(-1)).toMatchObject({ preview_over_budget: true })
        expect(logged('asset_mesh_memory')).toStrictEqual([expect.objectContaining({ triangles })])
        expect(logged('asset_mesh_memory')[0].reserved_bytes).toBeLessThanOrEqual(budget)
      },
    )

    it.each(dense)('measures %s by reading it again for what its triangles need', async (_, name, make, triangles) => {
      const { logged } = spyLogs()
      const file = await make()
      const read = vi.fn(async () => file.slice())

      expect(await queue.measureModel(name, file.byteLength, read)).toMatchObject({ modelDimensions: expect.any(Object) })
      expect(read.mock.calls.length).toBeGreaterThan(1)
      expect(logged('asset_mesh_memory')).toStrictEqual([expect.objectContaining({ triangles, reserved_bytes: expect.any(Number) })])
      expect(logged('asset_mesh_memory')[0].reserved_bytes).toBeGreaterThan(assetGenerationReservation(name, file.byteLength, false))
    })

    it.each(dense)('refuses to measure %s whose triangles need more than the whole budget', async (_, name, make, triangles) => {
      const file = await make()
      const budget = meshPassBytes(file.byteLength, { triangles, bytes: 0 }, { thumbnail: false, preview: false }) - 1
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
      expect(assetGenerationReservation(name, file.byteLength, false)).toBeLessThan(budget)

      await expect(queue.measureModel(name, file.byteLength, async () => file.slice())).rejects.toBeInstanceOf(MeshTooLargeError)
    })

    it('measures a 3MF whose guess before inflating is over the whole budget, when what it holds fits', async () => {
      const { logged } = spyLogs()
      // Long vertex tags, so the guess of a tag every 40 inflated bytes asks for more than its counted tags hold.
      const file = denseThreeMf(200, 1, 15)
      const demands: MeshDemand[] = []
      parseThreeMf(file, (demand) => void demands.push(demand))
      const needs = (demand: MeshDemand) => meshPassBytes(file.byteLength, demand, { thumbnail: false, preview: false })
      const held = Math.max(...demands.map(needs))
      const guessed = needs(demands[0].likely!)
      expect(guessed).toBeGreaterThan(held + 4 * 1024 * 1024)
      const budget = held + 1024 * 1024
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget })
      const read = vi.fn(async () => file.slice())

      expect(await queue.measureModel('long.3mf', file.byteLength, read)).toMatchObject({ modelDimensions: expect.any(Object) })
      // Refused once at the guess, which asks for the whole budget, and measured there.
      expect(read).toHaveBeenCalledTimes(2)
      expect(logged('asset_mesh_memory')).toStrictEqual([expect.objectContaining({ triangles: 80_000, reserved_bytes: budget })])
    })

    it('reserves again for a mesh its worker refused, with what the worker says it needs', async () => {
      const { logged } = spyLogs()
      const file = triangleStl()
      const needed = 64 * 1024 * 1024
      const worker = path.join(root, 'refusing-worker.mjs')
      await fs.promises.writeFile(
        worker,
        `import { parentPort, workerData } from 'node:worker_threads'
        if (workerData.budget.reserved < ${needed}) parentPort.postMessage({ ok: false, message: 'needs more', demand: { bytes: ${needed}, triangles: 7, withoutPreview: ${needed} } })
        else parentPort.postMessage({ ok: true, stage: 'complete', modelDimensions: { widthMm: 1, depthMm: 1, heightMm: 1 }, meshMemory: { triangles: 7, peakBytes: 1 } })`,
      )
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: { path: worker } })

      await queue.measureModel('part.stl', file.byteLength, async () => file.slice())

      expect(logged('asset_mesh_memory')).toStrictEqual([expect.objectContaining({ triangles: 7, reserved_bytes: needed })])
    })

    const denseForPlates = [
      ['a 3MF placing its grid many times', 'dense.3mf', () => denseThreeMf(40, 160), 3200 * 160],
      ['an OBJ grid', 'grid.obj', () => gridObj(200), 200 * 200 * 2],
    ] as const

    it.each(denseForPlates)(
      'builds a plate object of %s by reserving again for what its triangles need, writing it once',
      async (_, name, make, triangles) => {
        const { logged } = spyLogs()
        const file = make()
        await assets.write(`todo/${name}`, file)
        const xmlPath = path.join(root, 'plate.model')

        expect(await queue.writePlateObject(`todo/${name}`, { id: 1, name }, xmlPath)).toEqual({
          width: expect.any(Number),
          depth: expect.any(Number),
        })
        expect((await fs.promises.readFile(xmlPath, 'utf8')).match(/<object /g)).toHaveLength(1)
        expect(logged('asset_mesh_memory')).toStrictEqual([expect.objectContaining({ triangles, reserved_bytes: expect.any(Number) })])
        expect(logged('asset_mesh_memory')[0].reserved_bytes).toBeGreaterThan(plateBuildReservation(name, file.byteLength))
      },
    )

    it('builds a plate object of a 3MF grid by reading it twice: to learn its size, then within what its parse guessed', async () => {
      const { logged } = spyLogs()
      const file = denseThreeMf(200)
      await assets.write('todo/grid.3mf', file)
      const read = vi.spyOn(assets, 'read')
      onTestFinished(() => read.mockRestore())

      await queue.writePlateObject('todo/grid.3mf', { id: 1, name: 'SQ-1 grid.3mf' }, path.join(root, 'plate.model'))

      expect(read).toHaveBeenCalledTimes(2)
      expect(logged('asset_mesh_memory')).toStrictEqual([expect.objectContaining({ triangles: 200 * 200 * 2 })])
    })

    it('builds a plate object of a binary STL within what it first reserved, the most vertices its mesh can weld to', async () => {
      const { logged } = spyLogs()
      const file = gridStl(100)
      await assets.write('todo/plate.stl', file)

      await queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, path.join(root, 'plate.model'))

      expect(logged('asset_mesh_memory')).toStrictEqual([
        expect.objectContaining({ triangles: 100 * 100 * 2, reserved_bytes: plateBuildReservation('todo/plate.stl', file.byteLength) }),
      ])
    })

    it('fails a plate object whose parse needs more than the whole budget as too large, writing nothing', async () => {
      const file = denseThreeMf(40, 160)
      await assets.write('todo/dense.3mf', file)
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: 16 * 1024 * 1024 })
      const xmlPath = path.join(root, 'plate.model')

      await expect(queue.writePlateObject('todo/dense.3mf', { id: 1, name: 'SQ-1 dense.3mf' }, xmlPath)).rejects.toThrow(
        /^model needs \d+ MiB, more than the 16 MiB asset memory budget$/,
      )
      expect(fs.existsSync(xmlPath)).toBe(false)
    })

    // A budget that holds a model's triangles and twice as many vertices, short of a vertex a corner.
    const twoVerticesATriangle = (file: Uint8Array, triangles: number) =>
      platePassBytes(file.byteLength, { triangles, bytes: 0 }, triangles * 2)

    it('fails a plate object whose mesh welds to more vertices than the whole budget holds as too large, writing nothing', async () => {
      const xmlPath = path.join(root, 'plate.model')
      const loose = looseStl(20_000)
      await assets.write('todo/loose.stl', loose)
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: twoVerticesATriangle(loose, 20_000) })
      const refused = queue.writePlateObject('todo/loose.stl', { id: 1, name: 'SQ-1 loose.stl' }, xmlPath)
      await expect(refused).rejects.toBeInstanceOf(MeshTooLargeError)
      await expect(refused).rejects.toThrow(/^model’s 20000 triangles need \d+ MiB, more than the \d+ MiB asset memory budget$/)
      expect(fs.existsSync(xmlPath)).toBe(false)
    })

    it('builds a plate object whose guess of a vertex a corner is over the whole budget but whose mesh welds to fewer', async () => {
      const xmlPath = path.join(root, 'plate.model')
      // A closed surface welds to about half a vertex a triangle, so its guess of a vertex a corner never fails it.
      const closed = gridStl(100)
      await assets.write('todo/closed.stl', closed)
      queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
        sourceByteBudget: twoVerticesATriangle(closed, 100 * 100 * 2),
      })
      expect(await queue.writePlateObject('todo/closed.stl', { id: 1, name: 'SQ-1 closed.stl' }, xmlPath)).toEqual({ width: 5, depth: 5 })
    })
  })

  /**
   * A worker that stands in for the asset worker in the STEP slot tests, so they decide when each conversion ends instead
   * of timing it. It refuses a file that isn't STEP, as the real worker does. Each STEP conversion posts the label of its
   * file (see `labeledStep`) on a broadcast channel and waits there until the test releases it, then answers with a fixed
   * 20 mm cube. `next` waits for the next conversion to start and checks that no other is running. `reachedSlot` waits
   * until that many passes have asked for the slot, converting or waiting.
   */
  async function gatedWorker() {
    const name = `stlquest-step-slot-${crypto.randomUUID()}`
    const script = path.join(root, 'gated-worker.mjs')
    const stl = Buffer.from(triangleStl(20, 20, 20)).toString('base64')
    await fs.promises.writeFile(
      script,
      [
        "import { parentPort, workerData } from 'node:worker_threads'",
        'const { file, wants } = workerData',
        'const source = new TextDecoder().decode(file)',
        'if (wants.tessellate) {',
        "  if (!source.startsWith('ISO-10303-21;')) {",
        "    parentPort.postMessage({ ok: false, message: 'not a STEP file', invalidMesh: true })",
        '    process.exit(0)',
        '  }',
        `  const channel = new BroadcastChannel(${JSON.stringify(name)})`,
        '  const id = crypto.randomUUID()',
        '  const released = new Promise((resolve) => (channel.onmessage = (event) => event.data === id && resolve()))',
        "  channel.postMessage({ id, file: source.split('\\n')[1].slice(3, -3) })",
        '  await released',
        '  channel.close()',
        '}',
        `const stl = () => new Uint8Array(Buffer.from('${stl}', 'base64'))`,
        "if (wants.thumbnail) parentPort.postMessage({ ok: true, stage: 'thumbnail', thumbnailPng: new Uint8Array([137, 80, 78, 71]) })",
        'parentPort.postMessage({',
        "  ok: true, stage: 'complete', meshStl: wants.tessellate ? stl() : undefined, previewStl: wants.preview ? stl() : undefined,",
        '  modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 }, modelVolumeMm3: 8000, modelSurfaceAreaMm2: 2400,',
        '})',
      ].join('\n'),
    )
    const channel = new BroadcastChannel(name)
    channel.unref()
    const started: { id: string; file: string }[] = []
    const running = new Set<string>()
    let open = false
    let most = 0
    channel.onmessage = (event) => {
      const conversion = (event as MessageEvent<{ id: string; file: string }>).data
      if (open) return channel.postMessage(conversion.id)
      started.push(conversion)
      running.add(conversion.id)
      most = Math.max(most, running.size)
    }
    const pipeline = vi.spyOn(AssetGenerationQueue.prototype as unknown as { runPipeline: () => unknown }, 'runPipeline')
    onTestFinished(() => {
      // The slot is the process's, so a test that fails holding a conversion would hold up every test after it.
      open = true
      for (const id of running) channel.postMessage(id)
      pipeline.mockRestore()
    })
    let taken = 0
    return {
      workerConfig: { path: script },
      async next() {
        await vi.waitFor(() => expect(started.length).toBeGreaterThan(taken), { timeout: 4_000 })
        const { id, file } = started[taken++]
        expect([...running]).toEqual([id])
        return {
          file,
          release() {
            running.delete(id)
            channel.postMessage(id)
          },
        }
      },
      async reachedSlot(passes: number) {
        await vi.waitFor(() => expect(pipeline).toHaveBeenCalledTimes(passes), { timeout: 4_000 })
      },
      conversions: () => ({ conversions: started.length, most }),
    }
  }

  const roomForAll = { concurrency: 4, sourceByteBudget: 64 * 1024 * 1024 * 1024 }
  /** A real STEP file whose comment names it, so the gated worker can say which model is converting. */
  const labeledStep = (label: string) =>
    new Uint8Array([...new TextEncoder().encode(`ISO-10303-21;\n/* ${label} */`), ...stepFixture('cube-with-hole.step').slice(13)])

  async function geometryStatus(id: string) {
    return (await repository.assetGenerationJobs(id)).find((job) => job.stage === 'geometry')?.status
  }

  it('converts one STEP model at a time across workspace queues', async () => {
    const gate = await gatedWorker()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    const first = await requestWithFile(labeledStep('first'), 'first.step')
    const second = await requestWithFile(labeledStep('second'), 'second.step')

    await queue.enqueue(first)
    await other.enqueue(second)
    // Each queue's budget fits both, but the process converts one STEP model at a time. Without the slot, the second
    // conversion shows here only if its worker starts before the first is released; the turn tests below catch that every time.
    await gate.reachedSlot(2)
    ;(await gate.next()).release()
    ;(await gate.next()).release()
    await Promise.all([queue.idle(), other.idle()])

    expect(gate.conversions()).toEqual({ conversions: 2, most: 1 })
    expect((await repository.getRequest(first))!.meshPath).toMatch(/^meshes\//)
    expect((await repository.getRequest(second))!.meshPath).toMatch(/^meshes\//)
  })

  it('measures a STEP model for another workspace’s public form or quote after one conversion, not after this queue’s backlog', async () => {
    const gate = await gatedWorker()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    const backlog = [await requestWithFile(labeledStep('one'), 'one.step'), await requestWithFile(labeledStep('two'), 'two.step')]
    for (const id of backlog) await queue.enqueue(id)
    const converting = await gate.next()

    const bracketFile = labeledStep('bracket')
    const measuring = other.measureModel('Bracket.step', bracketFile.byteLength, async () => bracketFile.slice())
    await gate.reachedSlot(2)
    converting.release()

    // The visitor waits for the conversion already running, not for the print queued behind it.
    const bracket = await gate.next()
    expect(bracket.file).toBe('bracket')
    bracket.release()
    expect(await measuring).toMatchObject({ modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 } })
    ;(await gate.next()).release()
    await queue.idle()
    expect(gate.conversions()).toEqual({ conversions: 3, most: 1 })
    expect(await Promise.all(backlog.map(geometryStatus))).toEqual(['ready', 'ready'])
  })

  it('takes turns between workspaces, so one workspace’s backlog does not hold another’s STEP model behind all of it', async () => {
    const gate = await gatedWorker()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    const ours = await requestWithFile(labeledStep('ours'), 'ours.step')
    const theirs = await requestWithFile(labeledStep('theirs'), 'theirs.step')
    await queue.enqueue(ours)
    const converting = await gate.next()
    // A quote in the same workspace asks for the slot before the other workspace's print does.
    const quoteFile = labeledStep('quote')
    const quote = queue.measureModel('Quote.step', quoteFile.byteLength, async () => quoteFile.slice())
    await gate.reachedSlot(2)

    await other.enqueue(theirs)
    await gate.reachedSlot(3)
    converting.release()

    // The other workspace converts next, ahead of the quote that asked for the slot before it.
    const next = await gate.next()
    expect(next.file).toBe('theirs')
    next.release()
    ;(await gate.next()).release()
    await quote
    await Promise.all([queue.idle(), other.idle()])
    expect(gate.conversions()).toEqual({ conversions: 3, most: 1 })
    expect(await Promise.all([ours, theirs].map(geometryStatus))).toEqual(['ready', 'ready'])
  })

  /** Records what each pass logs, through the child logger `process` makes for its print. */
  function passLogs() {
    const entries: Record<string, unknown>[] = []
    const child = logger.child.bind(logger)
    const spy = vi.spyOn(logger, 'child').mockImplementation((...args: Parameters<typeof logger.child>) => {
      const log = child(...args)
      vi.spyOn(log, 'info').mockImplementation(
        ((entry: Record<string, unknown>) => void entries.push({ ...args[0], ...entry })) as typeof log.info,
      )
      return log
    })
    onTestFinished(() => spy.mockRestore())
    return (requestId: string, event: string) => entries.find((entry) => entry.request_id === requestId && entry.event === event)
  }

  // Within the default budget, two STEP models' reservations would fill it. Under a work lock, the queue schedules one
  // model at a time, and a print holds its scheduling place until its pass ends.
  it.each([
    ['', {}],
    [
      ' under a work lock',
      { concurrency: 1, workLocker: { newLock: () => ({ lock: vi.fn(), tryLock: vi.fn(async () => true), unlock: vi.fn() }) } },
    ],
  ])('lets a workspace’s other models pass its STEP models while they wait for the slot%s, and logs the wait', async (_, options) => {
    const gate = await gatedWorker()
    const logged = passLogs()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...options, workerConfig: gate.workerConfig })
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: gate.workerConfig })
    const theirs = await requestWithFile(labeledStep('theirs'), 'theirs.step')
    const waiting = await requestWithFile(labeledStep('waiting'), 'waiting.step')
    const behind = await requestWithFile(labeledStep('behind'), 'behind.step')
    const mesh = await requestWithFile()
    await other.enqueue(theirs)
    const converting = await gate.next()
    await queue.enqueue(waiting)
    await gate.reachedSlot(2)
    const heldFrom = performance.now()
    await queue.enqueue(behind)

    // The STL model passes both STEP models: one waits for the slot, and the other waits behind it without holding budget.
    await queue.enqueue(mesh)
    await vi.waitFor(async () => expect(await geometryStatus(mesh)).toBe('ready'), { timeout: 4_000 })
    expect(await Promise.all([waiting, behind].map(geometryStatus))).toEqual(['running', 'pending'])
    await gate.reachedSlot(3)
    const heldFor = performance.now() - heldFrom
    converting.release()
    ;(await gate.next()).release()
    ;(await gate.next()).release()
    await Promise.all([queue.idle(), other.idle()])

    expect(await Promise.all([waiting, behind].map(geometryStatus))).toEqual(['ready', 'ready'])
    expect(logged(waiting, 'asset_generation_completed')).toMatchObject({ outcome: 'success', slot_wait_ms: expect.any(Number) })
    expect(logged(waiting, 'asset_generation_completed')!.slot_wait_ms).toBeGreaterThanOrEqual(Math.floor(heldFor))
    // Only a STEP model waits for the slot.
    expect(logged(mesh, 'asset_generation_completed')).toMatchObject({ slot_wait_ms: undefined })
  })

  it('runs a STEP model that waited in the lane in the context of the request that queued it, not the one before it', async () => {
    const gate = await gatedWorker()
    const contexts = new Map<unknown, string | undefined>()
    const child = logger.child.bind(logger)
    const spy = vi.spyOn(logger, 'child').mockImplementation((...args: Parameters<typeof logger.child>) => {
      contexts.set(args[0].request_id, currentRequestId())
      return child(...args)
    })
    onTestFinished(() => spy.mockRestore())
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workerConfig: gate.workerConfig })
    const first = await requestWithFile(labeledStep('first'), 'first.step')
    const second = await requestWithFile(labeledStep('second'), 'second.step')
    const queueFrom = (httpRequestId: string, requestId: string) =>
      withRequestContext(
        new Request('http://localhost/api/v1/requests', { method: 'POST', headers: { 'x-request-id': httpRequestId } }),
        async () => {
          await queue.enqueue(requestId)
          return new Response(null, { status: 201 })
        },
      )

    await queueFrom('queued-first', first)
    const converting = await gate.next()
    await queueFrom('queued-second', second)
    converting.release()
    ;(await gate.next()).release()
    await queue.idle()

    // The second pass starts when the first ends, so it would otherwise log as the first print's request.
    expect([contexts.get(first), contexts.get(second)]).toEqual(['queued-first', 'queued-second'])
  })

  it('fails a quote that waits too long for the STEP slot as busy, and leaves the slot to the next model', async () => {
    const gate = await gatedWorker()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      ...roomForAll,
      workerConfig: gate.workerConfig,
      measureWaitMs: 50,
    })
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    await other.enqueue(await requestWithFile(labeledStep('theirs'), 'theirs.step'))
    const converting = await gate.next()
    const quote = labeledStep('quote')
    const warn = vi.spyOn(logger, 'warn')
    onTestFinished(() => warn.mockRestore())

    await expect(queue.measureModel('Quote.step', quote.byteLength, async () => quote.slice())).rejects.toBeInstanceOf(
      TessellationBusyError,
    )
    expect(warn).toHaveBeenCalledWith({ event: 'asset_measure_slot_busy', wait_ms: 50 }, expect.any(String))

    // The quote left the line, so the next STEP model converts once the one holding the slot ends.
    await other.enqueue(await requestWithFile(labeledStep('next'), 'next.step'))
    converting.release()
    const next = await gate.next()
    expect(next.file).toBe('next')
    next.release()
    await other.idle()
    expect(gate.conversions()).toEqual({ conversions: 2, most: 1 })
  })

  it('fails a quote that waits too long for room in the memory budget as busy, before reading it', async () => {
    const file = triangleStl(10, 20, 5)
    const budget = file.byteLength * ASSET_GENERATION_MEMORY_MULTIPLIER
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget, measureWaitMs: 20 })
    const release = holdSourceBudget(budget)
    const deadlines = holdBackTimers(20)
    const read = vi.fn(async () => file.slice())
    const warn = vi.spyOn(logger, 'warn')
    onTestFinished(() => warn.mockRestore())

    let settled = false
    const quote = queue.measureModel('quote.stl', file.byteLength, read).finally(() => (settled = true))
    const refused = quote.catch((error: unknown) => error)
    await setImmediate()
    expect(settled).toBe(false)
    deadlines.fire()
    expect(await refused).toBeInstanceOf(AssetMemoryBusyError)
    expect(read).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith({ event: 'asset_measure_memory_busy', wait_ms: 20 }, expect.any(String))

    // The quote took none of the budget with it, so the next model that needs all of it is measured once the hold ends.
    await release()
    expect(await queue.measureModel('next.stl', file.byteLength, async () => file.slice())).toMatchObject({
      modelDimensions: { widthMm: 10, depthMm: 20, heightMm: 5 },
    })
  })

  it('fails a plate build that waits too long for room in the memory budget as busy, writing nothing', async () => {
    const file = triangleStl(10, 4)
    const budget = file.byteLength * ASSET_GENERATION_MEMORY_MULTIPLIER
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget, measureWaitMs: 20 })
    await assets.write('todo/plate.stl', file)
    const xmlPath = path.join(root, 'plate.model')
    const release = holdSourceBudget(budget)
    const deadlines = holdBackTimers(20)
    const warn = vi.spyOn(logger, 'warn')
    onTestFinished(() => warn.mockRestore())

    let settled = false
    const build = queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, xmlPath).finally(() => (settled = true))
    const refused = build.catch((error: unknown) => error)
    // The build looks up the model's size before it waits.
    await vi.waitFor(() => expect(deadlines.waiting()).toBe(1))
    expect(settled).toBe(false)
    deadlines.fire()
    expect(await refused).toBeInstanceOf(AssetMemoryBusyError)
    expect(fs.existsSync(xmlPath)).toBe(false)
    expect(warn).toHaveBeenCalledWith({ event: 'asset_plate_memory_busy', wait_ms: 20 }, expect.any(String))

    // The build took none of the budget with it, so the next one builds as before once the hold ends.
    await release()
    expect(await queue.writePlateObject('todo/plate.stl', { id: 1, name: 'SQ-1 plate.stl' }, xmlPath)).toEqual({ width: 10, depth: 4 })
  })

  it('fails a sliced file that waits too long for room in the memory budget as busy, not as unreadable', async () => {
    const budget = SLICED_WORKER_HEAP_MB << 20
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget, measureWaitMs: 20 })
    const file = () => slicedPlateFile({ objects: [{ id: '1', name: 'Hull.stl', extrusionMm: 100 }] })
    const release = holdSourceBudget(budget)
    const deadlines = holdBackTimers(20)
    const warn = vi.spyOn(logger, 'warn')
    onTestFinished(() => warn.mockRestore())

    let settled = false
    const reading = queue.readSlicedFile(file()).finally(() => (settled = true))
    const refused = reading.catch((error: unknown) => error)
    await setImmediate()
    expect(settled).toBe(false)
    deadlines.fire()
    const error = await refused
    expect(error).toBeInstanceOf(AssetMemoryBusyError)
    expect(error).not.toBeInstanceOf(SlicedFileError)
    expect(warn).toHaveBeenCalledWith({ event: 'asset_sliced_memory_busy', wait_ms: 20 }, expect.any(String))
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'sliced_file_unreadable' }), expect.any(String))

    // The read took none of the budget with it, so the next one reads as before once the hold ends.
    await release()
    const plates = await queue.readSlicedFile(file())
    expect(plates.map(({ objects }) => objects.map(({ name }) => name))).toEqual([['Hull.stl']])
  })

  it('lets the models queued behind a quote that gave up on the memory budget take the room it waited for', async () => {
    const file = triangleStl()
    const budget = file.byteLength * ASSET_GENERATION_MEMORY_MULTIPLIER * 4
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: budget, measureWaitMs: 20 })
    // Half the budget stays held for the whole test.
    const release = holdSourceBudget(budget / 2)
    const deadlines = holdBackTimers(20)
    // The quote needs the whole budget, so it waits at the head of the line, and a print's small model waits behind it.
    const quote = queue.measureModel('quote.stl', budget / ASSET_GENERATION_MEMORY_MULTIPLIER, async () => file.slice())
    const refused = quote.catch((error: unknown) => error)
    const id = await requestWithFile(file)
    await queue.enqueue(id)
    await setImmediate()
    expect((await repository.getRequest(id))!.hasThumbnail).toBe(false)

    deadlines.fire()
    expect(await refused).toBeInstanceOf(AssetMemoryBusyError)
    // The print fits beside the hold, so it runs as soon as the quote leaves the line, not when the hold ends.
    await vi.waitFor(async () => expect((await repository.getRequest(id))!.hasThumbnail).toBe(true))
    await release()
    await queue.idle()
  })

  it('leaves the rest of the default budget to other models while a large STEP model converts', async () => {
    const MB = 1024 * 1024
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { measureWaitMs: 60_000 })
    // A 48 MB STEP file holds the bound on what a conversion can hold, about 3.2 GiB, not 48 MB times the STEP multiplier.
    let finishStep!: () => void
    const stepRead = new Promise<Uint8Array>((resolve) => (finishStep = () => resolve(stepFixture('cube-with-hole.step'))))
    let stepHolding!: () => void
    const holding = new Promise<void>((resolve) => (stepHolding = resolve))
    const step = queue.measureModel('Large.step', 48 * MB, async () => {
      stepHolding()
      return await stepRead
    })
    await holding

    // A mesh that needs 512 MiB fits beside it, so it is measured while the STEP model still holds its reservation.
    const mesh = triangleStl(10, 20, 5)
    expect(await queue.measureModel('model.stl', 128 * MB, async () => mesh.slice())).toMatchObject({
      modelDimensions: { widthMm: 10, depthMm: 20, heightMm: 5 },
    })
    finishStep()
    await step
  })

  it('converts nothing for a print whose work lease was lost while it waited for the STEP slot', async () => {
    const gate = await gatedWorker()
    const waiting = await requestWithFile(labeledStep('waiting'), 'waiting.step')
    let loseLease!: () => void
    const locker = {
      newLock: () => ({
        lock: vi.fn(),
        tryLock: vi.fn(async (_signal: AbortSignal, requestRelease: () => void) => {
          loseLease = requestRelease
          return true
        }),
        unlock: vi.fn(),
      }),
    }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      ...roomForAll,
      workerConfig: gate.workerConfig,
      workLocker: locker,
    })
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, { ...roomForAll, workerConfig: gate.workerConfig })
    await other.enqueue(await requestWithFile(labeledStep('theirs'), 'theirs.step'))
    const converting = await gate.next()
    await queue.enqueue(waiting)
    await gate.reachedSlot(2)

    loseLease()
    converting.release()
    await Promise.all([queue.idle(), other.idle()])
    await queue.shutdown()

    // Losing the lease says nothing about the print, so it waits for its next pass, unconverted.
    expect(gate.conversions()).toEqual({ conversions: 1, most: 1 })
    expect((await repository.assetGenerationJobs(waiting)).every((job) => job.status === 'pending')).toBe(true)
  })

  it('frees the STEP slot when a conversion fails, so the next STEP model still converts', async () => {
    const corrupt = await requestWithFile(stepFixture('cube-with-hole.step').slice(0, 9_000), 'broken.step')
    const next = await requestWithFile(stepFixture('cube-with-hole.step'), 'next.step')

    await queue.enqueue(corrupt)
    await queue.idle()
    await queue.enqueue(next)
    await queue.idle()

    expect(await geometryStatus(corrupt)).toBe('failed')
    expect((await repository.getRequest(next))!.meshPath).toMatch(/^meshes\//)
  })

  it('frees the STEP slot once a conversion ends, so a stalled thumbnail save holds no other workspace’s STEP model', async () => {
    const step = stepFixture('cube-with-hole.step')
    const other = new AssetGenerationQueue(repository, assets, events, telemetry)
    const stalled = await requestWithFile(step, 'stalled.step')
    const theirs = await requestWithFile(step, 'theirs.step')
    const stalledName = path.basename((await repository.getRequest(stalled))!.filePath!, '.step')
    const originalWrite = assets.write.bind(assets)
    let saving!: () => void
    const savingStarted = new Promise<void>((resolve) => (saving = resolve))
    let finishSave!: () => void
    const saveHeld = new Promise<void>((resolve) => (finishSave = resolve))
    const write = vi.spyOn(assets, 'write').mockImplementation(async (key, body) => {
      if (key.startsWith(`thumbnails/${stalledName}`)) {
        saving()
        await saveHeld
      }
      return await originalWrite(key, body)
    })

    await queue.enqueue(stalled)
    await savingStarted
    await other.enqueue(theirs)
    await other.idle()

    // The other workspace converted while this one's thumbnail save was still stuck.
    expect((await repository.getRequest(theirs))!.meshPath).toMatch(/^meshes\//)
    expect(await geometryStatus(stalled)).toBe('running')
    finishSave()
    await queue.idle()
    expect((await repository.getRequest(stalled))!.meshPath).toMatch(/^meshes\//)
    expect((await repository.getRequest(stalled))!.thumbnailPath).toBe(`thumbnails/${stalledName}.png`)
    write.mockRestore()
  })

  it('fails a STEP model whose thumbnail save fails, as it did inside the slot, and frees the slot for the next one', async () => {
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(repository, assets, events, { capture: async () => undefined, exception }, quickRetries)
    const step = stepFixture('cube-with-hole.step')
    const refused = await requestWithFile(step, 'refused.step')
    const next = await requestWithFile(step, 'next.step')
    const refusedName = path.basename((await repository.getRequest(refused))!.filePath!, '.step')
    const originalWrite = assets.write.bind(assets)
    const write = vi.spyOn(assets, 'write').mockImplementation(async (key, body) => {
      if (key.startsWith(`thumbnails/${refusedName}`)) throw Object.assign(new Error('forbidden'), { status: 403 })
      return await originalWrite(key, body)
    })

    await queue.enqueue(refused)
    await vi.waitFor(
      async () => {
        for (const stage of ['geometry', 'preview', 'thumbnail'] as const) {
          expect(await repository.assetGenerationJobs(refused)).toContainEqual(
            expect.objectContaining({ stage, status: 'failed', failureKind: 'storage' }),
          )
        }
      },
      { timeout: 4_000 },
    )
    await queue.enqueue(next)
    await queue.idle()

    expect(exception).toHaveBeenCalledTimes(1)
    expect((await repository.getRequest(next))!.meshPath).toMatch(/^meshes\//)
    write.mockRestore()
  })

  it('converts a model replaced by a STEP file while its job waited one at a time with other STEP models', async () => {
    const staging = new UploadStaging(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-assets-staging-')))
    await staging.initialize()
    const service = new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined })
    const admin = { id: 'owner', email: 'owner@example.com', name: 'Owner', role: 'admin' as const }
    const gate = await gatedWorker()
    const budget = { concurrency: 2, sourceByteBudget: 64 * 1024 * 1024 * 1024, workerConfig: gate.workerConfig }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, budget)
    const other = new AssetGenerationQueue(repository, assets, events, telemetry, budget)
    const first = await requestWithFile(stepFixture('cube-with-hole.step'), 'first.step')
    const swapped = await requestWithFile()

    // A measurement holds the other queue's whole budget, so its STL job waits, and the owner replaces the model with a
    // STEP file meanwhile.
    const fill = Math.floor(budget.sourceByteBudget / ASSET_GENERATION_MEMORY_MULTIPLIER)
    let finishRead!: (file: Uint8Array) => void
    const holding = other.measureModel('hold.stl', fill, () => new Promise((resolve) => (finishRead = resolve)))
    await vi.waitFor(() => expect(finishRead).toBeDefined())
    await other.enqueue(swapped)
    await vi.waitFor(() => expect(other.stats().pending).toBe(1))
    const uploadId = crypto.randomUUID()
    const part = staging.uploadPart(uploadId)
    await fs.promises.writeFile(part, stepFixture('cube-with-hole.step'))
    await repository.createUploadSession(uploadId, 'owner', Date.now() + 60_000, 3)
    await service.attachModel(uploadId, part, swapped, 'swapped.step', admin)

    // Once the hold ends, the replaced model and another workspace's STEP model are ready to convert together.
    finishRead(triangleStl())
    await holding
    await queue.enqueue(first)
    // The hold's pass and both STEP models have asked for the slot.
    await gate.reachedSlot(3)
    ;(await gate.next()).release()
    ;(await gate.next()).release()
    await Promise.all([queue.idle(), other.idle()])

    expect(gate.conversions()).toEqual({ conversions: 2, most: 1 })
    expect((await repository.getRequest(swapped))!.meshPath).toMatch(/^meshes\//)
  })

  it('replaces the mesh of a STEP model when the model is replaced', async () => {
    const staging = new UploadStaging(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-assets-staging-')))
    await staging.initialize()
    const service = new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined })
    const admin = { id: 'owner', email: 'owner@example.com', name: 'Owner', role: 'admin' as const }
    const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'cube.step')
    await queue.enqueue(id)
    await queue.idle()
    const before = (await repository.getRequest(id))!

    const replaceWith = async (file: Uint8Array, fileName: string) => {
      const uploadId = crypto.randomUUID()
      const part = staging.uploadPart(uploadId)
      await fs.promises.writeFile(part, file)
      await repository.createUploadSession(uploadId, 'owner', Date.now() + 60_000, 3)
      await service.attachModel(uploadId, part, id, fileName, admin)
      await queue.enqueue(id)
      await queue.idle()
      return (await repository.getRequest(id))!
    }

    const assembly = await replaceWith(stepFixture('assembly.step'), 'assembly.step')
    expect(assembly.meshPath).toMatch(/^meshes\//)
    expect(assembly.meshPath).not.toBe(before.meshPath)
    expect(assembly.modelDimensions).toEqual({ widthMm: 40, depthMm: 40, heightMm: 15 })
    expect(await assets.exists(assembly.meshPath!)).toBe(true)
    expect(await assets.exists(before.meshPath!)).toBe(false)

    const mesh = await replaceWith(sphereStl(20), 'sphere.stl')
    expect(mesh.meshPath).toBeUndefined()
    expect(await assets.exists(assembly.meshPath!)).toBe(false)
  })

  it('reassigns automatically assigned models after measuring their dimensions', async () => {
    await repository.changeInventory('printers', () => [
      { id: 'small', name: 'Small', printType: 'resin', widthMm: 100, depthMm: 100, heightMm: 100 },
      { id: 'large', name: 'Large', printType: 'resin', widthMm: 200, depthMm: 200, heightMm: 200 },
    ])
    const id = await requestWithFile(triangleStl(150, 80, 120))
    await repository.updateRequest(id, { printerId: 'small', requestedPrintType: null, automaticPrinterAssignment: true })

    await queue.enqueue(id)
    await queue.idle()

    expect(await repository.getRequest(id)).toMatchObject({
      printerId: 'large',
      automaticPrinterAssignment: true,
      modelDimensions: { widthMm: 150, depthMm: 80, heightMm: 120 },
    })
  })

  it('reports visual queue depth and configured concurrency', async () => {
    const id = await requestWithFile()
    expect(queue.stats()).toEqual({
      queued: 0,
      pending: 0,
      concurrency: 8,
      worker: false,
      visual: { queued: 0, running: 0, concurrency: 8 },
    })
    await queue.enqueue(id)
    expect(queue.stats().visual.queued + queue.stats().visual.running).toBe(1)
    await queue.idle()
  })

  it('processes multiple jobs concurrently', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { concurrency: 2 })
    const firstId = await requestWithFile()
    const secondId = await requestWithFile()
    const originalRead = assets.read.bind(assets)
    let startedReads = 0
    let resolveStarted!: () => void
    let releaseReads!: () => void
    const bothStarted = new Promise<void>((resolve) => (resolveStarted = resolve))
    const readsReleased = new Promise<void>((resolve) => (releaseReads = resolve))
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      startedReads += 1
      if (startedReads === 2) resolveStarted()
      await readsReleased
      return originalRead(key)
    })

    await queue.enqueue(firstId)
    await queue.enqueue(secondId)
    await bothStarted
    expect(queue.stats().visual).toEqual({ queued: 0, running: 2, concurrency: 2 })
    releaseReads()
    await queue.idle()
  })

  it('drains running jobs and leaves queued jobs pending during shutdown', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { concurrency: 1 })
    const firstId = await requestWithFile()
    const secondId = await requestWithFile()
    const originalRead = assets.read.bind(assets)
    let releaseFirst!: () => void
    const firstReleased = new Promise<void>((resolve) => (releaseFirst = resolve))
    let reads = 0
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      reads++
      if (reads === 1) await firstReleased
      return await originalRead(key)
    })

    await queue.enqueue(firstId)
    await queue.enqueue(secondId)
    const shutdown = queue.shutdown()
    releaseFirst()
    await shutdown

    expect(reads).toBe(1)
    expect(await repository.requestsNeedingAssets()).toContain(secondId)
  })

  it('skips remotely claimed jobs without occupying worker capacity', async () => {
    const firstId = await requestWithFile()
    const secondId = await requestWithFile()
    const secondPath = (await repository.getRequest(secondId))!.filePath
    const read = vi.spyOn(assets, 'read')
    const stat = vi.spyOn(assets, 'stat')
    const locker = {
      newLock: (id: string) => ({
        lock: vi.fn(),
        tryLock: vi.fn(async () => !id.endsWith(firstId)),
        unlock: vi.fn(),
      }),
    }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      concurrency: 1,
      sourceByteBudget: triangleStl().byteLength * 12,
      workLocker: locker,
    })

    await queue.enqueue(firstId)
    await queue.enqueue(secondId)
    await queue.idle()

    expect(read).toHaveBeenCalledWith(secondPath)
    expect(stat).not.toHaveBeenCalledWith((await repository.getRequest(firstId))!.filePath)
    expect(await repository.requestsNeedingAssets()).toContain(firstId)
  })

  it('requeues a running job when its distributed lock is lost', async () => {
    const id = await requestWithFile()
    let loseLock!: () => void
    const locker = {
      newLock: () => ({
        lock: vi.fn(),
        tryLock: vi.fn(async (_signal: AbortSignal, requestRelease: () => void) => {
          loseLock = requestRelease
          return true
        }),
        unlock: vi.fn(),
      }),
    }
    let releaseRead!: () => void
    let markReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => (markReadStarted = resolve))
    const readReleased = new Promise<void>((resolve) => (releaseRead = resolve))
    const originalRead = assets.read.bind(assets)
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      markReadStarted()
      await readReleased
      return await originalRead(key)
    })
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { workLocker: locker })

    await queue.enqueue(id)
    await readStarted
    loseLock()
    releaseRead()
    await queue.idle()

    expect((await repository.assetGenerationJobs(id)).every((job) => job.status === 'pending')).toBe(true)
  })

  it('does not start asset work while another replica migrates storage', async () => {
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read')
    const locker = {
      newLock: () => ({ lock: vi.fn(), tryLock: vi.fn(async () => true), unlock: vi.fn() }),
    }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      workLocker: locker,
      currentStorage: async () => false,
    })

    await queue.enqueue(id)
    await queue.idle()

    expect(read).not.toHaveBeenCalled()
  })

  it('resumes a print that a pass skipped while storage changed', async () => {
    const id = await requestWithFile()
    let storageCurrent = false
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { currentStorage: async () => storageCurrent })

    await queue.enqueue(id)
    await queue.idle()
    expect((await repository.getRequest(id))!.hasThumbnail).toBe(false)

    storageCurrent = true
    await queue.resumePending()
    await queue.idle()

    expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
    expect((await repository.assetGenerationJobs(id)).find((job) => job.stage === 'geometry')?.status).not.toBe('pending')
  })

  it('leaves storage failures to storage recovery when it resumes pending prints', async () => {
    const id = await storageFailedRequest()
    await queue.resumePending()
    await queue.idle()
    expect(await repository.storageFailedAssetGeneration(10)).toMatchObject([{ requestId: id }])
  })

  it('does not resume pending prints after shutdown', async () => {
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read')
    await queue.shutdown()
    await queue.resumePending()
    await queue.idle()
    expect(read).not.toHaveBeenCalled()
    expect(await repository.requestsNeedingAssets()).toContain(id)
  })

  it('measures a model that belongs to no request, within the same source budget', async () => {
    const file = triangleStl(10, 20, 5)
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      sourceByteBudget: file.byteLength * ASSET_GENERATION_MEMORY_MULTIPLIER,
    })

    expect(await queue.measureModel('model.stl', file.byteLength, async () => file.slice())).toMatchObject({
      modelDimensions: { widthMm: 10, depthMm: 20, heightMm: 5 },
    })
    const read = vi.fn(async () => new Uint8Array(file.byteLength + 1))
    // Too large to measure: refused before the file is read into memory.
    await expect(queue.measureModel('model.stl', file.byteLength + 1, read)).rejects.toBeInstanceOf(SourceTooLargeError)
    expect(read).not.toHaveBeenCalled()
    // Larger than it declared: refused once read.
    await expect(queue.measureModel('model.stl', file.byteLength, read)).rejects.toBeInstanceOf(SourceTooLargeError)
  })

  it('measures a STEP model that belongs to no request by tessellating it', async () => {
    const step = stepFixture('cube-with-hole.step')

    expect(await queue.measureModel('Bracket.step', step.byteLength, async () => step.slice())).toMatchObject({
      modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 },
    })
  })

  it('refuses to measure a STEP model over its share of the source budget, before reading it', async () => {
    const step = stepFixture('cube-with-hole.step')
    // An STL of this size fits; a STEP file may take only 1/64 of the budget.
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: step.byteLength * 64 - 1 })
    const read = vi.fn(async () => step.slice())

    await expect(queue.measureModel('Bracket.step', step.byteLength, read)).rejects.toBeInstanceOf(SourceTooLargeError)
    expect(read).not.toHaveBeenCalled()
  })

  it('reads a model to measure only once the source budget has room for it', async () => {
    const file = triangleStl(10, 20, 5)
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      sourceByteBudget: file.byteLength * ASSET_GENERATION_MEMORY_MULTIPLIER,
    })
    let finishFirstRead!: () => void
    const firstRead = new Promise<Uint8Array>((resolve) => (finishFirstRead = () => resolve(file.slice())))
    const secondRead = vi.fn(async () => file.slice())

    const first = queue.measureModel('model.stl', file.byteLength, async () => await firstRead)
    const second = queue.measureModel('model.stl', file.byteLength, secondRead)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(secondRead).not.toHaveBeenCalled()

    finishFirstRead()
    await Promise.all([first, second])
    expect(secondRead).toHaveBeenCalledOnce()
  })

  it('serializes jobs that each consume the source byte budget', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      concurrency: 2,
      sourceByteBudget: triangleStl().byteLength * 4,
    })
    const firstId = await requestWithFile()
    const secondId = await requestWithFile()
    const originalRead = assets.read.bind(assets)
    let startedReads = 0
    let releaseFirst!: () => void
    const firstReleased = new Promise<void>((resolve) => (releaseFirst = resolve))
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      startedReads += 1
      if (startedReads === 1) await firstReleased
      return originalRead(key)
    })

    await queue.enqueue(firstId)
    await queue.enqueue(secondId)
    await vi.waitFor(() => expect(startedReads).toBe(1))
    releaseFirst()
    await queue.idle()

    expect(startedReads).toBe(2)
  })

  it('runs smaller queued sources before larger ones', async () => {
    const file = triangleStl()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      concurrency: 1,
      sourceByteBudget: file.byteLength * 12,
    })
    const firstId = await requestWithFile(file)
    const secondId = await requestWithFile(file)
    const thirdId = await requestWithFile(file)
    const firstPath = (await repository.getRequest(firstId))!.filePath
    const secondPath = (await repository.getRequest(secondId))!.filePath
    const thirdPath = (await repository.getRequest(thirdId))!.filePath
    const originalRead = assets.read.bind(assets)
    const sizes = new Map([
      [firstPath, file.byteLength],
      [secondPath, file.byteLength],
      [thirdPath, file.byteLength / 2],
    ])
    const startedReads: string[] = []
    let releaseFirst!: () => void
    const firstReleased = new Promise<void>((resolve) => (releaseFirst = resolve))
    vi.spyOn(assets, 'stat').mockImplementation(async (key) => ({ size: sizes.get(key)! }))
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      startedReads.push(key)
      if (key === firstPath) await firstReleased
      return originalRead(key)
    })

    await queue.enqueue(firstId)
    await queue.enqueue(secondId)
    await queue.enqueue(thirdId)
    // Each enqueue measured its source before it returned, so all three wait in size order.
    await vi.waitFor(() => expect(startedReads).toEqual([firstPath]))
    releaseFirst()
    await vi.waitFor(() => expect(startedReads.length).toBeGreaterThanOrEqual(2))

    expect(startedReads[1]).toBe(thirdPath)
    await queue.idle()
  })

  it('runs small jobs concurrently within the source byte budget', async () => {
    const fileBytes = triangleStl().byteLength
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      concurrency: 2,
      sourceByteBudget: fileBytes * 8,
    })
    const firstId = await requestWithFile()
    const secondId = await requestWithFile()
    const originalRead = assets.read.bind(assets)
    let startedReads = 0
    let resolveStarted!: () => void
    let releaseReads!: () => void
    const bothStarted = new Promise<void>((resolve) => (resolveStarted = resolve))
    const readsReleased = new Promise<void>((resolve) => (releaseReads = resolve))
    vi.spyOn(assets, 'read').mockImplementation(async (key) => {
      startedReads += 1
      if (startedReads === 2) resolveStarted()
      await readsReleased
      return originalRead(key)
    })

    await queue.enqueue(firstId)
    await queue.enqueue(secondId)
    await bothStarted
    releaseReads()
    await queue.idle()

    expect(startedReads).toBe(2)
  })

  it('rejects sources that exceed the generation memory budget', async () => {
    const file = triangleStl()
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, {
      concurrency: 2,
      sourceByteBudget: file.byteLength * 2,
    })
    const id = await requestWithFile(file)
    const read = vi.spyOn(assets, 'read')

    await queue.enqueue(id)
    await queue.idle()

    expect(read).not.toHaveBeenCalled()
    expect(await repository.assetGenerationJobs(id)).toEqual([
      expect.objectContaining({
        stage: 'geometry',
        status: 'failed',
        failureKind: 'too_large',
        error: expect.stringContaining('generation limit'),
      }),
      expect.objectContaining({
        stage: 'preview',
        status: 'failed',
        failureKind: 'too_large',
        error: expect.stringContaining('generation limit'),
      }),
      expect.objectContaining({
        stage: 'thumbnail',
        status: 'failed',
        failureKind: 'too_large',
        error: expect.stringContaining('generation limit'),
      }),
    ])
  })

  it('rejects sources over the generation memory budget before reading them under a work lock too', async () => {
    const file = triangleStl()
    const locker = { newLock: () => ({ lock: vi.fn(), tryLock: vi.fn(async () => true), unlock: vi.fn() }) }
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { sourceByteBudget: file.byteLength * 2, workLocker: locker })
    const id = await requestWithFile(file)
    const read = vi.spyOn(assets, 'read')

    await queue.enqueue(id)
    await queue.idle()

    expect(read).not.toHaveBeenCalled()
    expect(await repository.assetGenerationJobs(id)).toContainEqual(
      expect.objectContaining({ stage: 'geometry', status: 'failed', failureKind: 'too_large' }),
    )
  })

  it('generates assets at the upload size limit', async () => {
    const id = await requestWithFile()
    vi.spyOn(assets, 'stat').mockResolvedValue({ size: MAX_UPLOAD_BYTES })

    await queue.enqueue(id)
    await queue.idle()

    expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
  })

  it('preserves a completed thumbnail when preview work is interrupted', async () => {
    const id = await requestWithFile()
    await repository.startAssetGeneration(id, ['thumbnail', 'preview'])
    await repository.finishAssetGeneration(id, 'thumbnail', { status: 'ready', path: 'thumbnails/model.png' })

    const restarted = new AssetGenerationQueue(repository, assets, events, telemetry)
    await restarted.backfill()
    await restarted.idle()
    expect(await repository.assetGenerationJobs(id)).toEqual([
      expect.objectContaining({ stage: 'geometry', status: 'skipped' }),
      expect.objectContaining({ stage: 'preview', status: 'skipped' }),
      expect.objectContaining({ stage: 'thumbnail', status: 'ready' }),
    ])
  })

  const quickRetries = { retryDelayMs: { initial: 10, max: 10 } }
  const storageBusy = () => Object.assign(new Error('storage busy'), { status: 503 })

  it('retries after a transient storage read failure', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, quickRetries)
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValueOnce(storageBusy())
    await queue.enqueue(id)
    await vi.waitFor(async () => expect(await repository.requestsNeedingAssets()).toEqual([]))
    await queue.idle()
    expect(read).toHaveBeenCalledTimes(2)
    expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
  })

  it('retries after a transient storage write failure without a restart', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, quickRetries)
    const id = await requestWithFile(sphereStl(20))
    const write = vi.spyOn(assets, 'write').mockRejectedValueOnce(storageBusy())
    await queue.enqueue(id)
    await vi.waitFor(async () => expect(await repository.requestsNeedingAssets()).toEqual([]))
    await queue.idle()
    expect(write.mock.calls.length).toBeGreaterThan(1)
    const request = (await repository.getRequest(id))!
    expect(request.hasThumbnail).toBe(true)
    expect(request.modelVolumeMm3).toBeGreaterThan(0)
  })

  it('fails a missing source once without retrying', async () => {
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(repository, assets, events, { capture: async () => undefined, exception }, quickRetries)
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValue(assetMissingError('todo/model.stl'))
    await queue.enqueue(id)
    await queue.idle()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await queue.idle()
    expect({ reads: read.mock.calls.length, reports: exception.mock.calls.length }).toEqual({ reads: 1, reports: 1 })
  })

  it('marks every stage failed after a permanent write failure', async () => {
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(repository, assets, events, { capture: async () => undefined, exception }, quickRetries)
    const id = await requestWithFile(sphereStl(20))
    const write = vi.spyOn(assets, 'write').mockRejectedValue(Object.assign(new Error('forbidden'), { status: 403 }))
    await queue.enqueue(id)
    await queue.idle()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await queue.idle()
    expect(write).toHaveBeenCalledTimes(1)
    expect(exception).toHaveBeenCalledTimes(1)
    expect((await repository.assetGenerationJobs(id)).filter((job) => job.status === 'running' || job.status === 'pending')).toEqual([])
  })

  it('fails transient errors once the retry limit is reached', async () => {
    const exception = vi.fn(async () => undefined)
    queue = new AssetGenerationQueue(
      repository,
      assets,
      events,
      { capture: async () => undefined, exception },
      { ...quickRetries, maxRetries: 2 },
    )
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValue(storageBusy())
    await queue.enqueue(id)
    await vi.waitFor(async () => expect(await repository.requestsNeedingAssets()).toEqual([]))
    await queue.idle()
    expect(read).toHaveBeenCalledTimes(3)
    expect(exception).toHaveBeenCalledTimes(1)
    expect((await repository.assetGenerationJobs(id)).every((job) => job.status === 'failed')).toBe(true)
  })

  it('records why each stage failed while keeping the storage error as its message', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...quickRetries, maxRetries: 0 })
    const exhausted = await requestWithFile()
    const missing = await requestWithFile()
    vi.spyOn(assets, 'read').mockImplementation(async (filePath) => {
      throw filePath === (await repository.getRequest(missing))!.filePath ? assetMissingError(filePath) : storageBusy()
    })
    await queue.enqueue(exhausted)
    await queue.enqueue(missing)
    await queue.idle()
    const outcomes = async (id: string) => [
      ...new Set((await repository.assetGenerationJobs(id)).map(({ error, failureKind }) => `${failureKind}: ${error}`)),
    ]
    expect({ exhausted: await outcomes(exhausted), missing: await outcomes(missing) }).toEqual({
      exhausted: ['storage: storage busy'],
      missing: [expect.stringMatching(/^permanent: asset missing/)],
    })
  })

  it('requeues stages that ran out of transient retries when storage recovers', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...quickRetries, maxRetries: 1 })
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValue(storageBusy())
    await queue.enqueue(id)
    await vi.waitFor(async () => expect(await repository.requestsNeedingAssets()).toEqual([]))
    await queue.idle()
    read.mockRestore()
    await queue.backfill()
    await queue.idle()
    expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
  })

  it('keeps permanent failures terminal when storage recovers', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, quickRetries)
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValue(assetMissingError('todo/model.stl'))
    await queue.enqueue(id)
    await queue.idle()
    await queue.backfill()
    await queue.idle()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['revoked credentials', () => Object.assign(new Error('forbidden'), { status: 403 })],
    ['an unclassified filesystem error', () => Object.assign(new Error('input/output error'), { code: 'EIO' })],
  ])('generates the assets on the next start after %s are fixed', async (_, storageFault) => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, quickRetries)
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValueOnce(storageFault())
    await queue.enqueue(id)
    await queue.idle()
    read.mockRestore()
    await queue.backfill()
    await queue.idle()
    expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
  })

  it('bounds the retries again after each storage recovery', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { ...quickRetries, maxRetries: 1 })
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValue(storageBusy())
    await queue.enqueue(id)
    await vi.waitFor(async () => expect(await repository.requestsNeedingAssets()).toEqual([]))
    await queue.idle()
    await queue.backfill()
    await vi.waitFor(async () => expect(await repository.requestsNeedingAssets()).toEqual([]))
    await queue.idle()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(read).toHaveBeenCalledTimes(4)
  })

  async function storageFailedRequest() {
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }))
    await queue.enqueue(id)
    await queue.idle()
    read.mockRestore()
    return id
  }

  it('generates storage-failed assets without a restart once storage is healthy again', async () => {
    const id = await storageFailedRequest()
    await queue.recoverStorageFailures(10)
    await queue.idle()
    expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
  })

  it('keeps permanent failures terminal during live storage recovery', async () => {
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValue(assetMissingError('todo/model.stl'))
    await queue.enqueue(id)
    await queue.idle()
    await queue.recoverStorageFailures(10)
    await queue.idle()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('recovers at most the batch limit of storage-failed prints per round', async () => {
    await storageFailedRequest()
    await storageFailedRequest()
    await storageFailedRequest()
    await queue.recoverStorageFailures(2)
    await queue.idle()
    expect(await repository.storageFailedAssetGeneration(10)).toHaveLength(1)
  })

  it('leaves storage failures in place while storage is still unhealthy', async () => {
    const id = await storageFailedRequest()
    vi.spyOn(assets, 'writable').mockRejectedValueOnce(new Error('storage unreachable'))
    await expect(queue.recoverStorageFailures(10)).rejects.toThrow('storage unreachable')
    expect(await repository.storageFailedAssetGeneration(10)).toMatchObject([{ requestId: id }])
  })

  describe('with a full managed storage allowance', () => {
    beforeEach(async () => {
      await repository.claimManagedStorage('owner', 1)
      queue = new AssetGenerationQueue(repository, new QuotaAssetStore(assets, 'workspace-id', repository), events, telemetry, {
        storageRoom: () => managedStorageRoom(repository),
      })
    })

    const leaveRoom = async (bytes: number) => await repository.reconcileManagedStorageUsage(MANAGED_STORAGE_QUOTA_BYTES - bytes)

    async function generate(id: string) {
      await queue.enqueue(id)
      await queue.idle()
    }

    async function sweep() {
      await queue.recoverStorageFailures(10)
      await queue.idle()
    }

    const failures = async (id: string) =>
      (await repository.assetGenerationJobs(id)).filter(({ status }) => status === 'failed').map(({ failureKind }) => failureKind)

    it.each(['thumbnail', 'mesh', 'preview'] as const)(
      'generates a print whose %s was refused only once usage has dropped enough for it',
      async (refused) => {
        const model = () => (refused === 'mesh' ? stepFixture('cube-with-hole.step') : sphereStl(200, 400, 330))
        const name = refused === 'mesh' ? 'Bracket.step' : 'model.stl'
        const writes = vi.spyOn(assets, 'write')
        await generate(await requestWithFile(model(), name))
        // The model itself is the first write; the pass then writes its assets in order.
        const written = writes.mock.calls.slice(1).map(([key, bytes]) => ({ folder: key.split('/')[0], bytes: bytes.byteLength }))
        const at = written.findIndex(({ folder }) => folder === { thumbnail: 'thumbnails', mesh: 'meshes', preview: 'previews' }[refused])
        expect(at).toBeGreaterThanOrEqual(0)

        const id = await requestWithFile(model(), name)
        await leaveRoom(written.slice(0, at + 1).reduce((total, { bytes }) => total + bytes, 0) - 1)
        const reads = vi.spyOn(assets, 'read')
        await generate(id)
        expect(await failures(id)).not.toEqual([])
        expect(reads).toHaveBeenCalledTimes(1)

        await sweep()
        await queue.backfill()
        await queue.idle()
        expect(reads).toHaveBeenCalledTimes(1)

        await leaveRoom(MANAGED_STORAGE_QUOTA_BYTES)
        await sweep()
        expect(reads).toHaveBeenCalledTimes(2)
        expect(await failures(id)).toEqual([])
        const request = (await repository.getRequest(id))!
        expect({ thumbnail: request.hasThumbnail, mesh: !!request.meshPath, preview: !!request.previewPath }).toMatchObject({
          [refused]: true,
        })
      },
    )

    it('converts a refused STEP model once more, and only when all its files fit', async () => {
      const id = await requestWithFile(stepFixture('cube-with-hole.step'), 'Bracket.step')
      await leaveRoom(0)
      const reserve = vi.spyOn(repository, 'reserveManagedAssetBytes')
      const reads = vi.spyOn(assets, 'read')
      await generate(id)
      const sizes = reserve.mock.calls.map(([bytes]) => bytes)
      expect(sizes.length).toBeGreaterThan(1)
      const needed = sizes.reduce((total, bytes) => total + bytes, 0)

      await leaveRoom(needed - 1)
      await sweep()
      expect(reads).toHaveBeenCalledTimes(1)

      await leaveRoom(needed)
      await sweep()
      expect(reads).toHaveBeenCalledTimes(2)
      expect(await failures(id)).toEqual([])
      expect((await repository.getRequest(id))!.meshPath).toBeDefined()
    })

    it('makes a refused thumbnail as soon as it fits, and the large preview once there is room for that', async () => {
      const id = await requestWithFile(sphereStl(200, 400, 330))
      await leaveRoom(0)
      const logged = passLogs()
      const reserve = vi.spyOn(repository, 'reserveManagedAssetBytes')
      const reads = vi.spyOn(assets, 'read')
      await generate(id)
      expect(logged(id, 'asset_generation_completed')).toMatchObject({ outcome: 'storage_refused' })
      const [thumbnail, preview] = reserve.mock.calls.map(([bytes]) => bytes)
      expect(preview).toBeGreaterThan(thumbnail)
      const print = async () => {
        const { hasThumbnail, previewPath } = (await repository.getRequest(id))!
        return { thumbnail: hasThumbnail, preview: !!previewPath }
      }

      await leaveRoom(thumbnail)
      await sweep()
      expect(await print()).toEqual({ thumbnail: true, preview: false })
      expect(reads).toHaveBeenCalledTimes(2)

      // What is left waits without another pass until it fits too.
      await leaveRoom(preview - 1)
      await sweep()
      expect(reads).toHaveBeenCalledTimes(2)

      await leaveRoom(preview)
      await sweep()
      expect(await print()).toEqual({ thumbnail: true, preview: true })
      expect(reads).toHaveBeenCalledTimes(3)
    })

    it('recovers only as many refused prints as fit together', async () => {
      const ids = [await requestWithFile(), await requestWithFile()]
      const sized = await requestWithFile()
      const writes = vi.spyOn(assets, 'write')
      await generate(sized)
      await leaveRoom(0)
      for (const id of ids) await generate(id)
      const needed = Math.max(...writes.mock.calls.map(([key, bytes]) => (key.startsWith('thumbnails/') ? bytes.byteLength : 0)))

      await leaveRoom(needed * 2 - 1)
      const reads = vi.spyOn(assets, 'read')
      await sweep()

      expect(reads).toHaveBeenCalledTimes(1)
      expect(await Promise.all(ids.map(failures))).toContainEqual([])
    })

    it('recovers a refused print once its workspace moves to storage without an allowance', async () => {
      const id = await requestWithFile()
      await leaveRoom(0)
      await generate(id)
      queue = new AssetGenerationQueue(repository, assets, events, telemetry)

      await sweep()

      expect((await repository.getRequest(id))!.hasThumbnail).toBe(true)
    })
  })

  it('does not probe storage when nothing failed on storage', async () => {
    const writable = vi.spyOn(assets, 'writable')
    await queue.recoverStorageFailures(10)
    expect(writable).not.toHaveBeenCalled()
  })

  it('does not recover storage failures after shutdown', async () => {
    const id = await storageFailedRequest()
    await queue.shutdown()
    await queue.recoverStorageFailures(10)
    expect(await repository.storageFailedAssetGeneration(10)).toMatchObject([{ requestId: id }])
  })

  it('leaves a print waiting out its retry delay to that retry when it resumes pending prints', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { retryDelayMs: { initial: 60_000, max: 60_000 } })
    const id = await requestWithFile()
    const read = vi.spyOn(assets, 'read').mockRejectedValueOnce(storageBusy())
    await queue.enqueue(id)
    await queue.idle()
    expect(read).toHaveBeenCalledTimes(1)
    await queue.resumePending()
    await queue.idle()
    expect(read).toHaveBeenCalledTimes(1)
    expect(await repository.requestsNeedingAssets()).toContain(id)
    await queue.shutdown()
  })

  it('stops retrying once the queue shuts down', async () => {
    queue = new AssetGenerationQueue(repository, assets, events, telemetry, { retryDelayMs: { initial: 1_000, max: 1_000 } })
    const id = await requestWithFile()
    vi.spyOn(assets, 'read').mockRejectedValue(storageBusy())
    await queue.enqueue(id)
    await queue.idle()
    await queue.shutdown()
    await new Promise((resolve) => setTimeout(resolve, 1_100))
    expect(queue.stats().queued).toBe(0)
  })
})

const raceBackends = process.env.POSTGRES_TEST_URL ? (['sqlite', 'postgres'] as const) : (['sqlite'] as const)

describe.each(raceBackends)('asset generation queue racing a model replacement (%s)', (dialect) => {
  let root: string
  let repository: DrizzleRepository

  async function resetPostgreSQL() {
    const url = process.env.POSTGRES_TEST_URL!
    if (!new URL(url).pathname.endsWith('_test')) throw new Error('POSTGRES_TEST_URL must name a database ending in _test')
    const client = postgres(url, { max: 1, onnotice: () => undefined })
    try {
      await client`DROP SCHEMA public CASCADE`
      await client`DROP SCHEMA IF EXISTS drizzle CASCADE`
      await client`CREATE SCHEMA public`
    } finally {
      await client.end()
    }
  }

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-assets-'))
    if (dialect === 'postgres') await resetPostgreSQL()
    repository = await DrizzleRepository.create(
      dialect === 'postgres' ? PostgreSQLBackend.open(process.env.POSTGRES_TEST_URL!) : createDatabase(':memory:'),
    )
    const now = new Date()
    await repository.database
      .insert(user)
      .values({
        id: 'owner',
        name: 'Owner',
        email: 'owner@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        role: 'requester',
      })
      .run()
  })

  afterEach(async () => {
    await repository.close()
    await fs.promises.rm(root, { recursive: true })
    if (dialect === 'postgres') await resetPostgreSQL()
  })

  it('publishes nothing of a STEP model replaced by a same-named one after the pass read the request, and converts the new one', async () => {
    const assets = new LocalAssetStore(root)
    await assets.initialize()
    const staging = new UploadStaging(await fs.promises.mkdtemp(path.join(root, 'staging-')))
    await staging.initialize()
    const events: EventBus = { publish: () => undefined }
    const service = new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined })
    const queue = new AssetGenerationQueue(repository, assets, events, telemetry)
    const admin = { id: 'owner', email: 'owner@example.com', name: 'Owner', role: 'admin' as const }
    const profiles = { machine: '{}', process: '{}', filament: '{}' }
    await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'PLA', engine: 'orcaslicer', profiles, digest: 'd' }])
    const id = await repository.createRequest({
      name: 'Bracket',
      sourceUrl: 'https://example.com/bracket',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const attach = async (file: Uint8Array, fileName: string) => {
      const uploadId = crypto.randomUUID()
      const part = staging.uploadPart(uploadId)
      await fs.promises.writeFile(part, file)
      await repository.createUploadSession(uploadId, 'owner', Date.now() + 60_000, 3)
      await service.attachModel(uploadId, part, id, fileName, admin)
    }
    // Every mesh stored or named describes the model the request held then; the cube is 20 mm wide, the assembly 40 mm.
    const storedWidth = async (key: string) => {
      const mesh = new Uint8Array(await new Response((await assets.read(key)).stream).arrayBuffer())
      const xs = parseStl(mesh).filter((_, index) => index % 3 === 0)
      return Math.round(Math.max(...xs) - Math.min(...xs))
    }
    const stored: number[] = []
    const write = assets.write.bind(assets)
    vi.spyOn(assets, 'write').mockImplementation(async (key, body) => {
      const written = await write(key, body)
      if (key.startsWith('meshes/')) stored.push(await storedWidth(key))
      return written
    })
    const published: { fileName?: string; meshWidthMm?: number; widthMm?: number }[] = []
    const finish = repository.finishAssetGeneration.bind(repository)
    vi.spyOn(repository, 'finishAssetGeneration').mockImplementation(async (...args) => {
      const recorded = await finish(...args)
      const request = (await repository.getRequest(id))!
      if (request.meshPath)
        published.push({
          fileName: request.fileName,
          meshWidthMm: await storedWidth(request.meshPath),
          widthMm: request.modelDimensions?.widthMm,
        })
      return recorded
    })
    // The second upload reads the request while it has only a link, so it names no model it replaces; it removes the
    // first once it commits. It lands after the pass read the first model's file, and before the pass claims its stages. Its
    // own enqueue can reach another replica, which can't take the print's lease while this pass holds it, so only this
    // pass queues the new model.
    const begin = repository.beginUploadOperation.bind(repository)
    let readLinkOnly!: () => void
    const linkOnlyRead = new Promise<void>((resolve) => (readLinkOnly = resolve))
    let land!: () => void
    const landing = new Promise<void>((resolve) => (land = resolve))
    vi.spyOn(repository, 'beginUploadOperation').mockImplementation(async (...args) => {
      if (args[1].kind === 'attach' && args[1].fileName === 'part.stp') {
        readLinkOnly()
        await landing
      }
      await begin(...args)
    })
    const second = attach(stepFixture('assembly.step'), 'part.stp')
    await linkOnlyRead
    const start = repository.startAssetGeneration.bind(repository)
    vi.spyOn(repository, 'startAssetGeneration').mockImplementationOnce(async (...args) => {
      land()
      await second
      await start(...args)
    })

    await attach(stepFixture('cube-with-hole.step'), 'part.step')
    await queue.enqueue(id)
    await vi.waitFor(
      async () => expect((await repository.assetGenerationJobs(id)).map((job) => job.status)).toEqual(['ready', 'skipped', 'ready']),
      { timeout: 30_000 },
    )
    await queue.idle()
    const request = (await repository.getRequest(id))!
    const now = Date.now()
    const claimed = await repository.claimEstimateJob(
      (candidates, presets, printers) =>
        nextEstimateClaim(candidates, presets, new Map(printers.map((printer) => [printer.id, printer.printType])), now),
      { id: 'claim', claimedAt: now, leaseExpiresAt: now + 60_000 },
    )

    // Each distinct mesh the store got and the request named, however many stages wrote or finished.
    const distinct = <T>(items: T[]) => [...new Set(items.map((item) => JSON.stringify(item)))].map((item) => JSON.parse(item) as T)
    expect({
      stored: distinct(stored),
      published: distinct(published),
      dimensions: request.modelDimensions,
      claimed: claimed.job && { modelPath: claimed.job.modelPath, modelRevision: claimed.job.modelRevision },
    }).toEqual({
      stored: [40],
      published: [{ fileName: 'part.stp', meshWidthMm: 40, widthMm: 40 }],
      dimensions: { widthMm: 40, depthMm: 40, heightMm: 15 },
      claimed: { modelPath: request.meshPath, modelRevision: 2 },
    })
    expect(request.meshPath).toBe(`meshes/${id}__part.stl`)
  }, 60_000)
})
