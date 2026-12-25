import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAssetKey } from '../core/assetKeys'
import {
  account as accountTable,
  assetGenerationJobs,
  member,
  operations,
  organization,
  requests,
  subscription,
  user,
  webhookDeliveries,
  webhookEndpoints,
  webhookOutbox,
} from '../db/schema'
import type { AuthContext } from 'better-auth'
import type { WorkLocker } from './workLock'

async function signUp(instance: Awaited<ReturnType<typeof import('./app').app>>, email: string, name: string) {
  const signup = await instance.auth.api.signUpEmail({ body: { email, password: 'password1234', name }, returnHeaders: true })
  return new Headers({
    cookie: signup.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; '),
  })
}

/** Stores a webhook endpoint for `request.created` straight through a workspace's repository, as a seed. */
async function seedWebhookEndpoint(
  repository: { createWebhookEndpoint(endpoint: import('../core/webhooks').NewWebhookEndpoint, now: number): Promise<boolean> },
  url: string,
) {
  const { webhookEndpointInput } = await import('./webhooks')
  const { endpoint } = webhookEndpointInput({ url, events: ['request.created'] }, { publicOnly: false })
  expect(await repository.createWebhookEndpoint(endpoint, Date.now())).toBe(true)
  return endpoint
}

async function stubManagedStorage() {
  vi.stubEnv('STLQUEST_HOSTED', 'true')
  vi.stubEnv('STLQUEST_HOSTED_STORAGE_BUCKET', 'models')
  vi.stubEnv('STLQUEST_HOSTED_STORAGE_ENDPOINT', 'https://storage.example.com')
  vi.stubEnv('STLQUEST_HOSTED_STORAGE_ACCESS_KEY_ID', 'access')
  vi.stubEnv('STLQUEST_HOSTED_STORAGE_SECRET_ACCESS_KEY', 'secret')
  const { S3AssetStore } = await import('../adapters/s3')
  vi.spyOn(S3AssetStore.prototype, 'initialize').mockResolvedValue(undefined)
  vi.spyOn(S3AssetStore.prototype, 'writable').mockResolvedValue(undefined)
  vi.spyOn(S3AssetStore.prototype, 'inventory').mockResolvedValue({ files: 1, folders: 0, bytes: 4, entries: [], truncated: false })
  vi.spyOn(S3AssetStore.prototype, 'sweepTrash').mockResolvedValue(undefined)
  vi.spyOn(S3AssetStore.prototype, 'stat').mockResolvedValue(undefined)
  vi.spyOn(S3AssetStore.prototype, 'write').mockResolvedValue(undefined)
}

/** A workspace on included storage, entitled to `claimer` and co-owned by `coOwner`. */
async function sharedManagedWorkspace(
  instance: Awaited<ReturnType<typeof import('./app').app>>,
  claimer: { headers: Headers; id: string },
  coOwnerId: string,
) {
  const shared = await instance.createWorkspace(claimer.headers, 'Shared farm')
  await instance.repository.database
    .insert(member)
    .values({ id: 'co-owner-in-shared-farm', organizationId: shared.id, userId: coOwnerId, role: 'owner', createdAt: new Date() })
    .run()
  const { encryptSetting } = await import('./integrations')
  const repository = await instance.repository.scoped(shared.id)
  await repository.setSettings({ storageEncrypted: encryptSetting({ adapter: 'managed' }) }, ['storage'])
  await repository.claimManagedStorage(claimer.id, 3)
  return shared
}

describe('app initialization', () => {
  let temporary: string | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    delete process.env.DATA_DIR
    delete process.env.PRINTS_DIR
    vi.unstubAllEnvs()
    await (await import('./app')).resetApp()
    vi.resetModules()
    if (temporary) await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('closes the shared publisher once after workspace runtimes stop', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-publisher-shutdown-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { CentrifugoPublisher } = await import('./realtimePublisher')
    const closed = vi.spyOn(CentrifugoPublisher.prototype, 'close')
    try {
      const { app } = await import('./app')
      const instance = await app()
      await instance.defaultWorkspaceRuntime()
      await instance.close()
      expect(closed).toHaveBeenCalledOnce()
      expect(closed).toHaveBeenCalledWith(expect.any(AbortSignal))
    } finally {
      closed.mockRestore()
    }
  })

  it('records local mode so a later distributed cutover drains local uploads again', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-local-mode-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.setDeploymentSetting('distributed-runtime-mode', 'distributed')
    await seed.close()

    const { app } = await import('./app')
    const instance = await app()

    expect(await instance.repository.getDeploymentSetting('distributed-runtime-mode')).toBe('local')
  })

  it('boots with unwritable storage and recovers once settings point somewhere writable', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const invalidPrints = path.join(temporary, 'not-a-directory')
    await fs.promises.writeFile(invalidPrints, 'blocked')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.setSetting('storage', { adapter: 'local', root: invalidPrints })
    await seed.close()

    const { app } = await import('./app')
    const broken = await app()
    const runtime = await broken.defaultWorkspaceRuntime()
    expect(runtime.storageReady).toBe(false)
    expect(runtime.storageError).toContain('not-a-directory')
    await fs.promises.rm(invalidPrints)
    await fs.promises.mkdir(invalidPrints)
    await expect(runtime.recoverStorage()).resolves.toBe(true)
    expect(runtime.storageReady).toBe(true)
    expect(runtime.storageError).toBeUndefined()
  })

  it('retries storage that was unavailable at startup without a restart', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-late-storage-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const invalidPrints = path.join(temporary, 'not-a-directory')
    await fs.promises.writeFile(invalidPrints, 'blocked')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.setSetting('storage', { adapter: 'local', root: invalidPrints })
    await seed.close()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { app } = await import('./app')
      const runtime = await (await app()).defaultWorkspaceRuntime()
      await fs.promises.rm(invalidPrints)
      await fs.promises.mkdir(invalidPrints)

      await vi.advanceTimersByTimeAsync(10 * 60_000)

      await vi.waitFor(() => expect(runtime.storageReady).toBe(true))
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a store copy changed just now to the sweep when an instance with other instances starts, and queues assets for each copy the sweep makes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-store-copies-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const { STALE_MODEL_COPY_MS } = await import('../core/modelCopyHold')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    const now = new Date()
    await repository.database
      .insert(user)
      .values({ id: 'owner', name: 'Owner', email: 'owner@example.com', emailVerified: true, createdAt: now, updatedAt: now })
      .run()
    await repository.database.insert(organization).values({ id: 'farm', name: 'Farm', slug: 'farm', createdAt: now }).run()
    const workspace = (await repository.listWorkspaces())[0]
    const farm = await repository.scoped('farm')
    // The dragon's model sits at its stable key, as the startup asset migrations leave it.
    const source = await farm.createRequest({ name: 'Dragon', quantity: 1, ownerUserId: 'owner', sourceUrl: 'https://example.com/dragon' })
    const sourcePath = createAssetKey(source, 'dragon.stl')
    await repository.database.update(requests).set({ fileName: 'dragon.stl', filePath: sourcePath }).where(eq(requests.id, source)).run()
    await fs.promises.mkdir(path.dirname(path.join(process.env.PRINTS_DIR, 'farm', sourcePath)), { recursive: true })
    await fs.promises.writeFile(path.join(process.env.PRINTS_DIR, 'farm', sourcePath), 'solid dragon\nendsolid dragon\n')
    // Two store order requests wait for the dragon's model; a stopped run left one copy idle, another instance is writing the other.
    const journal = async (name: string, updatedAt: number) => {
      const requestId = await farm.createRequest({ name, quantity: 1, ownerUserId: 'owner', sourceUrl: 'https://example.com/dragon' })
      const payload = {
        kind: 'copyModel',
        requestId,
        sourceRequestId: source,
        sourcePath,
        destinationPath: createAssetKey(requestId, 'dragon.stl'),
        fileName: 'dragon.stl',
      }
      await repository.database
        .insert(operations)
        .values({
          id: crypto.randomUUID(),
          workspaceId: 'farm',
          kind: 'copyModel',
          requestId,
          payloadJson: JSON.stringify(payload),
          state: 'prepared',
          createdAt: updatedAt,
          updatedAt,
        })
        .run()
      return requestId
    }
    const idle = await journal('Idle copy', Date.now() - STALE_MODEL_COPY_MS - 60_000)
    const fresh = await journal('Fresh copy', Date.now())

    const { UploadStaging } = await import('../adapters/staging')
    const { TusUploadStore } = await import('../adapters/tus')
    const { OptionalPostHogTelemetry } = await import('./optionalTelemetry')
    const staging = new UploadStaging(process.env.DATA_DIR)
    await staging.initialize()
    const workLocker: WorkLocker = { newLock: () => ({ lock: async () => undefined, unlock: async () => undefined }) }
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { createWorkspaceRuntime } = await import('./app')
      const runtime = await createWorkspaceRuntime({
        rootRepository: repository,
        workspace,
        staging,
        tusUploads: new TusUploadStore(process.env.DATA_DIR),
        telemetry: new OptionalPostHogTelemetry(() => false),
        invalidate: async () => undefined,
        workLocker,
      })
      expect(runtime.storageReady).toBe(true)

      expect(await farm.getRequest(idle)).toMatchObject({ fileName: 'dragon.stl' })
      expect((await farm.getRequest(fresh))?.filePath).toBeUndefined()
      expect((await farm.listOperations()).map((operation) => (operation.payload as { requestId?: string }).requestId)).toEqual([fresh])

      // The other instance stops before finishing; once the copy sits idle, the sweep takes it.
      await repository.database
        .update(operations)
        .set({ updatedAt: Date.now() - STALE_MODEL_COPY_MS - 60_000 })
        .where(eq(operations.requestId, fresh))
        .run()
      await vi.advanceTimersByTimeAsync(10 * 60_000)

      await vi.waitFor(async () => expect(await farm.getRequest(fresh)).toMatchObject({ fileName: 'dragon.stl' }))
      await vi.waitFor(async () =>
        expect(
          await repository.database.select().from(assetGenerationJobs).where(eq(assetGenerationJobs.requestId, fresh)).all(),
        ).not.toEqual([]),
      )
      expect(await farm.listOperations()).toEqual([])
      await runtime.close()
    } finally {
      vi.useRealTimers()
      await repository.close()
    }
  })

  it('boots a workspace runtime when the recovery lease cannot be acquired and retries once it can', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-recovery-lease-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.database.insert(organization).values({ id: 'farm', name: 'Farm', slug: 'farm', createdAt: new Date() }).run()
    const workspace = (await repository.listWorkspaces())[0]

    const { UploadStaging } = await import('../adapters/staging')
    const { TusUploadStore } = await import('../adapters/tus')
    const { OptionalPostHogTelemetry } = await import('./optionalTelemetry')
    const staging = new UploadStaging(process.env.DATA_DIR)
    await staging.initialize()

    // Simulates a contended recovery lease that times out on acquisition until it frees up.
    let acquirable = false
    const workLocker: WorkLocker = {
      newLock: (id) => ({
        lock: async () => {
          if (id.startsWith('recovery:') && !acquirable) throw new Error(`Acquire mutex ${id} timeout`)
        },
        unlock: async () => undefined,
      }),
    }

    const { createWorkspaceRuntime } = await import('./app')
    const runtime = await createWorkspaceRuntime({
      rootRepository: repository,
      workspace,
      staging,
      tusUploads: new TusUploadStore(process.env.DATA_DIR),
      telemetry: new OptionalPostHogTelemetry(() => false),
      invalidate: async () => undefined,
      workLocker,
    })

    // A rejected acquisition must degrade gracefully, not blow up the whole runtime boot.
    expect(runtime.storageReady).toBe(false)

    // ...and clearing the memo lets the next call retry rather than replay a rejected promise.
    acquirable = true
    await expect(runtime.recoverStorage()).resolves.toBe(true)
    expect(runtime.storageReady).toBe(true)

    await runtime.close()
    await repository.close()
  })

  it('keeps writable storage ready when trash cleanup fails', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-trash-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { LocalAssetStore } = await import('../adapters/filesystem')
    vi.spyOn(LocalAssetStore.prototype, 'sweepTrash').mockRejectedValueOnce(new Error('cleanup unavailable'))
    const { app } = await import('./app')

    const runtime = await (await app()).defaultWorkspaceRuntime()

    expect(runtime.storageReady).toBe(true)
  })

  it('loads a workspace with initialized but unwritable storage as not ready', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-unwritable-probe-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { LocalAssetStore } = await import('../adapters/filesystem')
    vi.spyOn(LocalAssetStore.prototype, 'writable').mockRejectedValueOnce(new Error('storage is read-only'))
    const { app } = await import('./app')
    const instance = await app()

    await expect(instance.defaultWorkspaceRuntime()).resolves.toMatchObject({ storageReady: false })
    await expect(instance.defaultWorkspaceRuntime()).resolves.toMatchObject({ storageError: 'storage is read-only' })
  })

  it('boots with Dropbox storage disconnected so an admin can recover it', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-dropbox-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.setSetting('storage', { adapter: 'dropbox', root: 'STL Quest' })
    await seed.close()

    const { app } = await import('./app')
    const instance = await app()
    await expect(instance.defaultWorkspaceRuntime()).resolves.toMatchObject({
      storageReady: false,
      storage: { adapter: 'dropbox', root: 'STL Quest' },
    })
  })

  it('clears a rejected singleton and recovers after a transient database failure', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-db-'))
    const blocked = path.join(temporary, 'blocked')
    await fs.promises.writeFile(blocked, 'not a directory')
    process.env.DATA_DIR = path.join(blocked, 'data')
    const { app } = await import('./app')
    await expect(app()).rejects.toThrow()
    process.env.DATA_DIR = path.join(temporary, 'data')
    await expect(app()).resolves.toMatchObject({ repository: expect.anything(), defaultWorkspaceRuntime: expect.any(Function) })
  })

  it('reconciles workflow changes in a cached app instance', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-workflow-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const reconcileWorkflow = vi.spyOn(DrizzleRepository.prototype, 'reconcileWorkflow')
    const { app } = await import('./app')
    await app()
    const state = (globalThis as Record<symbol, { workflowVersion?: string } | undefined>)[Symbol.for('stlquest.app')]
    state!.workflowVersion = 'older-workflow'

    await app()

    expect(reconcileWorkflow).toHaveBeenCalledOnce()
  })

  it('shuts down telemetry when the application closes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-telemetry-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { OptionalPostHogTelemetry } = await import('./optionalTelemetry')
    const shutdown = vi.spyOn(OptionalPostHogTelemetry.prototype, 'shutdown')
    const { app } = await import('./app')
    const instance = await app()

    await instance.close()

    expect(shutdown).toHaveBeenCalledOnce()
  })

  it('starts outside the request that first needed it, whose person its timers would keep', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-detached-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { currentRequestLogContext, withServerFunctionContext } = await import('./requestContext')
    const { DrizzleRepository } = await import('../db/repository')
    const open = DrizzleRepository.open.bind(DrizzleRepository)
    const contexts: unknown[] = []
    vi.spyOn(DrizzleRepository, 'open').mockImplementation((...args) => {
      contexts.push(currentRequestLogContext())
      return open(...args)
    })
    const { app } = await import('./app')

    await withServerFunctionContext(new Request('http://print.test/_serverFn/a'), async () => {
      expect(currentRequestLogContext()).toBeDefined()
      await app()
    })

    expect(contexts).toEqual([undefined])
  })

  it('stops server telemetry as soon as it is turned off, and starts it again', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-opt-out-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { PostHog } = await import('posthog-node')
    const sent = vi.spyOn(PostHog.prototype, 'capture').mockImplementation(() => undefined)
    const { app } = await import('./app')
    const instance = await app()

    for (const enabled of [true, false, true]) {
      await instance.applyTelemetrySetting({ enabled })
      instance.telemetry.capture('person', `enabled_${enabled}`)
    }

    expect(sent.mock.calls.map(([event]) => (event as { event: string }).event)).toEqual(['enabled_true', 'enabled_true'])
  })

  it.each([
    [undefined, 1],
    [{ enabled: false }, 0],
  ])('reports a failed migration unless telemetry is off (setting: %o)', async (setting, reports) => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-migration-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    // The logger reports errors to error tracking only at a level that writes them.
    vi.stubEnv('LOG_LEVEL', 'error')
    const { DrizzleRepository } = await import('../db/repository')
    const migrated = await DrizzleRepository.open()
    if (setting) await migrated.setDeploymentSetting('telemetry', setting)
    await migrated.close()
    const { SQLiteBackend } = await import('../db/backends/sqlite')
    vi.spyOn(SQLiteBackend.prototype, 'migrateSchema').mockRejectedValue(new Error('migration failed'))
    const { PostHog } = await import('posthog-node')
    const captured = vi.spyOn(PostHog.prototype, 'captureException').mockImplementation(() => undefined)
    const { app } = await import('./app')

    await expect(app()).rejects.toThrow('migration failed')

    expect(captured.mock.calls.filter(([error]) => (error as Error).message === 'migration failed')).toHaveLength(reports)
  })

  it('starts in hosted mode without a configured auth URL', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-hosted-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('BETTER_AUTH_URL', '')
    const { app } = await import('./app')
    const starting = app()

    await expect(starting).resolves.toBeDefined()
    await (await starting).close()
  })

  it('uses a configured auth URL outside hosted mode', async () => {
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000/')
    const { resolveAuthUrl } = await import('./app')

    expect(resolveAuthUrl()).toBe('http://localhost:3000')
  })

  it('accepts an auth URL that ends in the base path', async () => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://example.com/stlquest/')
    vi.stubEnv('BASE_PATH', '/stlquest')
    const { resolveAuthUrl } = await import('./app')

    expect(resolveAuthUrl()).toBe('https://example.com')
  })

  it('keeps an auth URL with a path as it is without a base path', async () => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://example.com/api/auth/')
    const { resolveAuthUrl } = await import('./app')

    expect(resolveAuthUrl()).toBe('https://example.com/api/auth')
  })

  it('accepts an auth URL without the base path', async () => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://example.com')
    vi.stubEnv('BASE_PATH', '/stlquest')
    const { resolveAuthUrl } = await import('./app')

    expect(resolveAuthUrl()).toBe('https://example.com')
  })

  it('rejects an auth URL whose path is not the base path', async () => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://example.com/other')
    vi.stubEnv('BASE_PATH', '/stlquest')
    const { resolveAuthUrl } = await import('./app')

    expect(() => resolveAuthUrl()).toThrow('BASE_PATH')
  })

  it('does not initialize workspace storage until the workspace is accessed', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-lazy-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const workspacePrints = path.join(process.env.PRINTS_DIR, 'test-workspace')
    const { logger } = await import('./logger')
    const warn = vi.spyOn(logger, 'warn')
    const { app } = await import('./app')
    const instance = await app()

    await expect(fs.promises.stat(workspacePrints)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'workspace_asset_layout_cleanup_failed' }), expect.anything())
    await instance.defaultWorkspaceRuntime()
    await expect(fs.promises.stat(workspacePrints)).resolves.toMatchObject({ isDirectory: expect.any(Function) })
  })

  it('prunes expired forwarded orders hourly in workspaces nobody opened since the restart', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-pending-orders-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.database.insert(organization).values({ id: 'farm', name: 'Farm', slug: 'farm', createdAt: new Date() }).run()
    const order = (id: string, receivedAt: number) => ({ id, messageId: id, vendor: 'bambu-lab' as const, lines: [], receivedAt })
    const farm = await seed.scoped('farm')
    await farm.receivePendingOrder(order('expired', 0))
    await farm.receivePendingOrder(order('fresh', Date.now()))
    await seed.close()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { app } = await import('./app')
      const instance = await app()
      const pending = async () => (await (await instance.repository.scoped('farm')).listPendingOrders(-1)).map(({ id }) => id)

      await vi.waitFor(async () => expect(await pending()).toEqual(['fresh']))
      await (await instance.repository.scoped('farm')).receivePendingOrder(order('expired-later', 1))
      await vi.advanceTimersByTimeAsync(60 * 60_000)

      await vi.waitFor(async () => expect(await pending()).toEqual(['fresh']))
      // The workspace's runtime never started, so its storage folder was never made.
      await expect(fs.promises.stat(path.join(process.env.PRINTS_DIR, 'farm'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('delivers due webhooks and prunes old deliveries in workspaces nobody opened since the restart, until it closes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-webhooks-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const received: string[] = []
    const server = http.createServer((request, response) => {
      received.push(String(request.headers['stlquest-event-id']))
      request.resume().on('end', () => response.writeHead(204).end())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.database.insert(organization).values({ id: 'farm', name: 'Farm', slug: 'farm', createdAt: new Date() }).run()
    const endpoint = await seedWebhookEndpoint(await seed.scoped('farm'), `http://127.0.0.1:${port}/hooks`)
    const queue = async (database: typeof seed.database, id: string, createdAt: number) => {
      await database.insert(webhookOutbox).values({ workspaceId: 'farm', id, type: 'request.created', payloadJson: '{}', createdAt }).run()
      await database
        .insert(webhookDeliveries)
        .values({
          workspaceId: 'farm',
          id: `delivery-${id}`,
          endpointId: endpoint.id,
          eventId: id,
          status: 'pending',
          nextAttemptAt: createdAt,
          createdAt,
        })
        .run()
    }
    await queue(seed.database, 'due', Date.now())
    // Older than the delivery log keeps, so the first prune removes it before any sweep can send it.
    await queue(seed.database, 'expired', 0)
    await seed.close()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { app } = await import('./app')
      const instance = await app()
      const deliveries = async () =>
        (await instance.repository.database.select().from(webhookDeliveries).all()).map(({ eventId, status }) => [eventId, status])

      await vi.waitFor(async () => expect(await deliveries()).toEqual([['due', 'succeeded']]))
      expect(received).toEqual(['due'])
      await queue(instance.repository.database, 'later', Date.now())
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(received).toEqual(['due', 'later']))

      await instance.close()
      // Every sweep stopped with the app, so none is left to run on its closed database.
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('emails the admins of a workspace whose endpoint its delivery sweep switches off', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-webhook-switch-off-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    // A port nothing listens on, so every attempt fails to connect.
    const closed = http.createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const { port } = closed.address() as { port: number }
    await new Promise((resolve) => closed.close(resolve))
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    const joined = new Date()
    await seed.database.insert(organization).values({ id: 'farm', name: 'Farm', slug: 'farm', createdAt: joined }).run()
    await seed.database
      .insert(user)
      .values({ id: 'owner', name: 'Owner', email: 'owner@example.com', emailVerified: true, createdAt: joined, updatedAt: joined })
      .run()
    await seed.database
      .insert(member)
      .values({ id: 'farm-owner', organizationId: 'farm', userId: 'owner', role: 'owner', createdAt: joined })
      .run()
    const url = `http://127.0.0.1:${port}/hooks`
    const endpoint = await seedWebhookEndpoint(await seed.scoped('farm'), url)
    const now = Date.now()
    await seed.database
      .update(webhookEndpoints)
      .set({ failingSince: now - 4 * 24 * 3_600_000 })
      .where(eq(webhookEndpoints.id, endpoint.id))
      .run()
    await seed.database
      .insert(webhookOutbox)
      .values({ workspaceId: 'farm', id: 'due', type: 'request.created', payloadJson: '{}', createdAt: now })
      .run()
    await seed.database
      .insert(webhookDeliveries)
      .values({
        workspaceId: 'farm',
        id: 'delivery-due',
        endpointId: endpoint.id,
        eventId: 'due',
        status: 'pending',
        nextAttemptAt: now,
        createdAt: now,
      })
      .run()
    await seed.close()
    // The deployment's mail server, standing in for SMTP: it records each message the app sends through it.
    const sent: import('../adapters/email').EmailMessage[] = []
    const email = await import('../adapters/email')
    vi.spyOn(email, 'buildEmailDelivery').mockReturnValue({
      send: async (message) => void sent.push(message),
      verify: async () => undefined,
    })

    const { app } = await import('./app')
    const instance = await app()
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 10_000 })
    expect(sent[0]).toMatchObject({ to: 'owner@example.com', subject: 'A webhook endpoint in Farm was switched off' })
    expect(sent[0].text).toContain(`127.0.0.1:${port}/hooks`)
    const [stored] = await instance.repository.database.select().from(webhookEndpoints).all()
    expect(stored).toMatchObject({ enabled: false })
    await instance.close()
    expect(sent).toHaveLength(1)
  })

  it('reloads only the workspace whose storage migration completes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-migration-invalidation-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.database
      .insert(organization)
      .values([
        { id: 'workspace-a', name: 'Workspace A', slug: 'workspace-a', createdAt: new Date() },
        { id: 'workspace-b', name: 'Workspace B', slug: 'workspace-b', createdAt: new Date() },
      ])
      .run()
    await seed.close()
    const { app } = await import('./app')
    const instance = await app()
    const first = await instance.publicWorkspace('workspace-a')
    const unaffected = await instance.publicWorkspace('workspace-b')

    await first.storageMigration.start({ adapter: 'local', root: path.join(temporary, 'migrated') })
    await first.storageMigration.waitForIdle()

    expect(await app()).toBe(instance)
    expect(await instance.publicWorkspace('workspace-a')).not.toBe(first)
    expect(await instance.publicWorkspace('workspace-b')).toBe(unaffected)
  })

  it('gives every new workspace a private storage namespace and preserves legacy storage paths', async () => {
    const { canonicalCloudStorageConfig, workspaceStorageConfig } = await import('./app')

    expect(workspaceStorageConfig({ adapter: 'local', root: '/shared' }, 'workspace-a')).toEqual({
      adapter: 'local',
      root: path.join('/shared', 'workspace-a'),
    })
    expect(workspaceStorageConfig({ adapter: 'local', root: '/shared' }, 'workspace-b')).toEqual({
      adapter: 'local',
      root: path.join('/shared', 'workspace-b'),
    })
    expect(
      workspaceStorageConfig(
        {
          adapter: 's3',
          endpoint: 'https://s3.example.com',
          region: 'us-east-1',
          bucket: 'prints',
          prefix: 'shared',
          accessKeyId: 'key',
          secretAccessKey: 'secret',
          forcePathStyle: false,
        },
        'workspace-a',
      ),
    ).toMatchObject({ prefix: 'shared/workspace-a' })
    expect(
      workspaceStorageConfig(
        { adapter: 'webdav', endpoint: 'https://storage.example.com/dav', root: 'shared', username: 'user', password: 'secret' },
        'workspace-a',
      ),
    ).toMatchObject({ root: 'shared/workspace-a' })
    expect(workspaceStorageConfig({ adapter: 'google-drive', root: '', layout: 'workspace-root-v1' }, 'workspace-a')).toEqual({
      adapter: 'google-drive',
      root: 'stlquest-workspace-a',
      layout: 'workspace-root-v1',
    })
    expect(workspaceStorageConfig({ adapter: 'google-drive', root: '' }, 'workspace-a')).toEqual({
      adapter: 'google-drive',
      root: 'workspace-a',
    })
    expect(workspaceStorageConfig({ adapter: 'google-drive', root: 'legacy' }, 'workspace-a')).toEqual({
      adapter: 'google-drive',
      root: 'legacy/workspace-a',
    })
    expect(canonicalCloudStorageConfig({ adapter: 'google-drive', root: 'legacy' })).toEqual({
      adapter: 'google-drive',
      root: '',
      layout: 'workspace-root-v1',
    })
    expect(canonicalCloudStorageConfig({ adapter: 'google-drive', root: '', layout: 'workspace-root-v1' })).toBeUndefined()
    expect(workspaceStorageConfig({ adapter: 'local', root: '/legacy' }, 'legacy-workspace')).toEqual({
      adapter: 'local',
      root: '/legacy',
    })
    expect(workspaceStorageConfig({ adapter: 'local', root: '/legacy' }, 'legacy-workspace', true)).toEqual({
      adapter: 'local',
      root: path.join('/legacy', 'legacy-workspace'),
    })
  })

  it('migrates legacy workspace assets into a private storage namespace on startup', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-legacy-storage-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const sourcePath = path.join(process.env.PRINTS_DIR, 'todo', 'model.stl')
    await fs.promises.mkdir(path.dirname(sourcePath), { recursive: true })
    await fs.promises.writeFile(sourcePath, 'model')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    const now = new Date()
    await seed.database
      .insert(user)
      .values({ id: 'owner', name: 'Owner', email: 'owner@example.com', emailVerified: true, createdAt: now, updatedAt: now })
      .run()
    await seed.database.insert(organization).values({ id: 'legacy-workspace', name: 'STL Quest', slug: 'stl-quest', createdAt: now }).run()
    await seed.database
      .insert(member)
      .values({ id: 'legacy-owner', organizationId: 'legacy-workspace', userId: 'owner', role: 'owner', createdAt: now })
      .run()
    const requestId = await (
      await seed.scoped('legacy-workspace')
    ).createRequest({
      name: 'Model',
      fileName: 'model.stl',
      filePath: 'todo/model.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    await seed.close()

    const { app, resolveStorageConfig } = await import('./app')
    const instance = await app()
    const runtime = await instance.defaultWorkspaceRuntime()
    await runtime.storageMigration.waitForIdle()
    const stablePath = createAssetKey(requestId, 'model.stl')
    const destinationPath = path.join(process.env.PRINTS_DIR, 'legacy-workspace', stablePath)
    const migrated = await app()
    const repository = await migrated.repository.scoped('legacy-workspace')

    expect(await repository.getSetting('legacy-storage-namespace')).toBe(true)
    await expect(fs.promises.readFile(destinationPath, 'utf8')).resolves.toBe('model')
    await expect(fs.promises.stat(sourcePath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await repository.getRequest(requestId))?.filePath).toBe(stablePath)
    expect(await resolveStorageConfig(repository)).toEqual({
      adapter: 'local',
      root: process.env.PRINTS_DIR,
    })
  })

  it('preserves stale-looking parts with live durable sessions and removes expired ones', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-uploads-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const uploads = path.join(process.env.DATA_DIR, 'uploads')
    await fs.promises.mkdir(uploads, { recursive: true })
    const live = path.join(uploads, 'live-upload-id.part')
    const expired = path.join(uploads, 'expired-upload-id.part')
    await Promise.all([fs.promises.writeFile(live, 'live'), fs.promises.writeFile(expired, 'expired')])
    const old = new Date(Date.now() - 2 * 86_400_000)
    await Promise.all([fs.promises.utimes(live, old, old), fs.promises.utimes(expired, old, old)])
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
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
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    const liveExpiry = Date.now() + 60_000
    await repository.createUploadSession('live-upload-id', 'owner', liveExpiry, 3)
    await repository.reserveUpload('live-upload-id', 'owner', 4, liveExpiry, { count: 3, bytes: 100 })
    const expiredExpiry = Date.now() - 1
    await repository.createUploadSession('expired-upload-id', 'owner', expiredExpiry, 3)
    await repository.reserveUpload('expired-upload-id', 'owner', 7, expiredExpiry, { count: 3, bytes: 100 })
    await repository.close()
    const { app } = await import('./app')
    await app()
    expect(await fs.promises.readFile(live, 'utf8')).toBe('live')
    await expect(fs.promises.stat(expired)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('enables telemetry until an admin opts out', async () => {
    const { resolveTelemetryConfig } = await import('./app')
    const repository = { getSetting: () => undefined }
    expect(await resolveTelemetryConfig(repository as never)).toEqual({ enabled: true })
  })

  it('allows self-signup until a super admin turns it off', async () => {
    const { resolveSelfSignupConfig } = await import('./app')
    expect(await resolveSelfSignupConfig({ getSetting: async () => undefined } as never)).toEqual({ enabled: true })
    expect(await resolveSelfSignupConfig({ getSetting: async () => ({ enabled: false }) } as never)).toEqual({ enabled: false })
  })

  /** Whether the app's shell on `platform` may begin a native sign-in: the nonce it asks for first. */
  const nativeNonce = async (instance: Awaited<ReturnType<typeof import('./app').app>>, platform: string) =>
    (
      await instance.auth.handler(
        new Request('http://localhost:3000/api/auth/native-auth-token/nonce', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
          body: JSON.stringify({ platform }),
        }),
      )
    ).status

  it('keeps native social sign-in off where the app is bound until the deployment setting turns it on, and back off, without a restart', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-native-sign-in-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    vi.stubEnv('AUTH_GOOGLE_CLIENT_ID', 'google-id')
    vi.stubEnv('AUTH_GOOGLE_CLIENT_SECRET', 'google-secret')
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STLQUEST_HOSTED_APPLE_TEAM_ID', 'ABCDE12345')
    vi.stubEnv('STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT', 'production')
    const { app, NATIVE_SOCIAL_SIGN_IN_SETTING } = await import('./app')
    const instance = await app()

    expect([...instance.nativeAppBinding.platforms]).toEqual(['ios'])
    expect(await nativeNonce(instance, 'ios')).toBe(403)
    // The key releases before the app binding read stays theirs: on, it opens nothing here, and this release never writes it.
    await instance.repository.setDeploymentSetting('native-social-sign-in', { enabled: true })
    expect(await nativeNonce(instance, 'ios')).toBe(403)
    await instance.repository.setDeploymentSetting(NATIVE_SOCIAL_SIGN_IN_SETTING, { enabled: true })
    expect([await nativeNonce(instance, 'ios'), await nativeNonce(instance, 'android')]).toEqual([200, 403])
    await instance.repository.setDeploymentSetting(NATIVE_SOCIAL_SIGN_IN_SETTING, { enabled: false })
    expect(await nativeNonce(instance, 'ios')).toBe(403)
  })

  it("logs a failed Play Integrity decode from a sign-in start through the app's logger", async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-native-play-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    const account = { client_email: 'verifier@example.test', private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }) }
    vi.stubEnv('AUTH_GOOGLE_CLIENT_ID', 'google-id')
    vi.stubEnv('AUTH_GOOGLE_CLIENT_SECRET', 'google-secret')
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STLQUEST_HOSTED_PLAY_INTEGRITY_PROJECT_NUMBER', '123456789')
    vi.stubEnv('STLQUEST_HOSTED_PLAY_INTEGRITY_SERVICE_ACCOUNT', Buffer.from(JSON.stringify(account)).toString('base64'))
    vi.stubEnv('STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS', Array(32).fill('AB').join(':'))
    const reaching = globalThis.fetch
    // Google is unreachable, so the decode the start asks for fails.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input)).hostname.endsWith('.googleapis.com')) throw new Error('offline')
      return reaching(input, init)
    })
    const { logger } = await import('./logger')
    const warn = vi.spyOn(logger, 'warn')
    const { app, NATIVE_SOCIAL_SIGN_IN_SETTING } = await import('./app')
    const instance = await app()
    await instance.repository.setDeploymentSetting(NATIVE_SOCIAL_SIGN_IN_SETTING, { enabled: true })
    const post = (endpoint: string, body: unknown) =>
      instance.auth.handler(
        new Request(`http://localhost:3000/api/auth/native-auth-token/${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
          body: JSON.stringify(body),
        }),
      )
    const { nonce } = (await (await post('nonce', { platform: 'android' })).json()) as { nonce: string }

    const started = await post('start', {
      action: 'sign-in',
      provider: 'google',
      challenge: 'c'.repeat(43),
      next: '/',
      requestSignUp: false,
      platform: 'android',
      nonce,
      integrityToken: 'integrity-token',
    })

    expect(started.status).toBe(403)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'native_play_integrity_failed' }), 'native app binding problem')
  })

  it('keeps native social sign-in off on a self-hosted install even with the setting on', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-native-unbound-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    vi.stubEnv('AUTH_GOOGLE_CLIENT_ID', 'google-id')
    vi.stubEnv('AUTH_GOOGLE_CLIENT_SECRET', 'google-secret')
    vi.stubEnv('STLQUEST_HOSTED_APPLE_TEAM_ID', 'ABCDE12345')
    vi.stubEnv('STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT', 'production')
    const { app, NATIVE_SOCIAL_SIGN_IN_SETTING } = await import('./app')
    const instance = await app()
    await instance.repository.setDeploymentSetting(NATIVE_SOCIAL_SIGN_IN_SETTING, { enabled: true })

    expect([...instance.nativeAppBinding.platforms]).toEqual([])
    expect([await nativeNonce(instance, 'ios'), await nativeNonce(instance, 'android')]).toEqual([403, 403])
  })

  it('resolves the default storage folder to an absolute path', async () => {
    vi.stubEnv('PRINTS_DIR', './local/prints')
    const { resolveStorageConfig } = await import('./app')
    const repository = { getSetting: () => undefined }

    expect(await resolveStorageConfig(repository as never)).toEqual({ adapter: 'local', root: path.resolve('./local/prints') })
  })

  it('does not move an existing unconfigured workspace to managed storage when deployment credentials are added', async () => {
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_BUCKET', 'models')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_ENDPOINT', 'https://account.r2.cloudflarestorage.com')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_ACCESS_KEY_ID', 'access')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_SECRET_ACCESS_KEY', 'secret')
    vi.stubEnv('PRINTS_DIR', '/existing/prints')
    const { resolveStorageConfig } = await import('./app')

    expect(await resolveStorageConfig({ getSetting: async () => undefined } as never)).toEqual({
      adapter: 'local',
      root: '/existing/prints',
    })
  })

  it('uses PRINTS_DIR_OVERRIDE instead of an encrypted local storage path', async () => {
    vi.stubEnv('PRINTS_DIR_OVERRIDE', './restored/prints')
    vi.stubEnv('INTEGRATIONS_ENCRYPTION_KEY', Buffer.alloc(32).toString('base64url'))
    const { encryptSetting } = await import('./integrations')
    const encrypted = encryptSetting({ adapter: 'local', root: '/original/prints' })
    const repository = { getSetting: (key: string) => (key === 'storageEncrypted' ? encrypted : undefined) }
    const { resolveStorageConfig } = await import('./app')

    expect(await resolveStorageConfig(repository as never)).toEqual({ adapter: 'local', root: path.resolve('./restored/prints') })
  })

  it('keeps encrypted remote storage when PRINTS_DIR_OVERRIDE is set', async () => {
    vi.stubEnv('PRINTS_DIR_OVERRIDE', './restored/prints')
    vi.stubEnv('INTEGRATIONS_ENCRYPTION_KEY', Buffer.alloc(32).toString('base64url'))
    const { encryptSetting } = await import('./integrations')
    const storage = { adapter: 'webdav', endpoint: 'https://storage.example.com', root: 'models', username: 'user', password: 'secret' }
    const encrypted = encryptSetting(storage)
    const repository = { getSetting: (key: string) => (key === 'storageEncrypted' ? encrypted : undefined) }
    const { resolveStorageConfig } = await import('./app')

    expect(await resolveStorageConfig(repository as never)).toEqual(storage)
  })

  it('starts a new workspace without inheriting storage', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-workspace-storage-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const prints = path.join(temporary, 'prints')
    process.env.PRINTS_DIR = path.join(temporary, 'default-prints')
    const { DrizzleRepository } = await import('../db/repository')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await seed.setSetting('storage', { adapter: 'local', root: prints })
    await seed.close()

    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = new Headers({
      cookie: signup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    const workspace = await instance.createWorkspace(headers, 'Second farm')
    await instance.setActiveWorkspace(workspace.id, headers)
    const runtime = await instance.workspace(headers)

    expect(await runtime.repository.getSetting('storageEncrypted')).toBeUndefined()
    expect(runtime.storage).toEqual({ adapter: 'local', root: process.env.PRINTS_DIR })
    expect(runtime.storageReady).toBe(true)
  })

  it('creates one runtime per workspace and rejects non-members', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-workspaces-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const ownerSignup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const ownerHeaders = new Headers({
      cookie: ownerSignup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    const primary = await instance.workspace(ownerHeaders)
    const secondaryWorkspace = await instance.repository.createWorkspace(primary.identity, 'Second farm')
    await instance.setActiveWorkspace(secondaryWorkspace.id, ownerHeaders)
    const [secondary, sameSecondary] = await Promise.all([instance.workspace(ownerHeaders), instance.workspace(ownerHeaders)])
    const explicitPrimary = await instance.workspace(ownerHeaders, primary.workspace.slug)
    const primaryRequest = await primary.repository.createRequest({
      name: 'Primary model',
      fileName: 'primary.stl',
      filePath: 'todo/primary.stl',
      quantity: 1,
      ownerUserId: primary.identity.id,
    })

    expect(sameSecondary.service).toBe(secondary.service)
    expect(explicitPrimary.service).toBe(primary.service)
    expect(explicitPrimary.workspace.id).toBe(primary.workspace.id)
    expect(await secondary.repository.getRequest(primaryRequest)).toBeUndefined()

    const outsiderSignup = await instance.auth.api.signUpEmail({
      body: { email: 'outsider@example.com', password: 'password1234', name: 'Outsider' },
      returnHeaders: true,
    })
    const outsiderHeaders = new Headers({
      cookie: outsiderSignup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    await expect(instance.setActiveWorkspace(secondaryWorkspace.id, outsiderHeaders)).rejects.toMatchObject({ status: 404 })
    await expect(instance.workspace(outsiderHeaders, secondaryWorkspace.slug)).rejects.toMatchObject({ status: 404 })
  })

  it('gives a session and a slicer link only the rights the stored workspace role grants', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-workspace-roles-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const owner = await instance.workspace(await signUp(instance, 'owner@example.com', 'Owner'))
    const helperHeaders = await signUp(instance, 'helper@example.com', 'Helper')
    const helperId = (await instance.workspace(helperHeaders)).identity.id
    const store = async (role: string) =>
      instance.repository.database
        .update(member)
        .set({ role: role as 'member' })
        .where(and(eq(member.organizationId, owner.workspace.id), eq(member.userId, helperId)))
        .run()
    const rights = async () => {
      const [, , , payload, signature] = instance
        .signSlicerLink({ workspaceId: owner.workspace.id, userId: helperId, requestId: 'request-1' })
        .split('/')
      return {
        session: (await instance.workspace(helperHeaders, owner.workspace.slug)).identity.role,
        slicerLink: (await instance.slicerLinkWorkspace(payload, signature))?.identity.role,
      }
    }

    // Test mode makes every account an owner of the test workspace, so each case stores the helper's role itself.
    await store('member')
    expect(await rights()).toEqual({ session: 'requester', slicerLink: 'requester' })
    await store('admin,member')
    expect(await rights()).toEqual({ session: 'requester', slicerLink: 'requester' })
    await store('admin')
    expect(await rights()).toEqual({ session: 'admin', slicerLink: 'admin' })
  })

  it('keeps a workspace last-active date after the member switches to another workspace', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-member-activity-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'owner@example.com', 'Owner')
    const primary = await instance.workspace(headers)
    const secondary = await instance.createWorkspace(headers, 'Second farm')
    await instance.setActiveWorkspace(secondary.id, headers)
    await instance.workspace(headers)

    expect(await primary.repository.listMemberActivity()).toEqual([{ userId: primary.identity.id, lastActiveAt: expect.any(Number) }])
  })

  it('records member activity in the workspace a session switches to', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-member-activity-switch-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'owner@example.com', 'Owner')
    const secondary = await instance.createWorkspace(headers, 'Second farm')
    await instance.setActiveWorkspace(secondary.id, headers)
    const runtime = await instance.workspace(headers)

    expect(await runtime.repository.listMemberActivity()).toEqual([{ userId: runtime.identity.id, lastActiveAt: expect.any(Number) }])
  })

  it('skips the member activity write for an hour after recording it in the same process', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-member-activity-throttle-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const recorded = vi.spyOn(DrizzleRepository.prototype, 'recordMemberActivity')
    const now = vi.spyOn(Date, 'now')
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'owner@example.com', 'Owner')
    const start = Date.parse('2026-07-12T12:00:00.000Z')
    now.mockReturnValue(start)
    await instance.workspace(headers)
    now.mockReturnValue(start + 59 * 60_000)
    await instance.workspace(headers)
    now.mockReturnValue(start + 61 * 60_000)
    await instance.workspace(headers)

    expect(recorded.mock.calls.map(([, at]) => at)).toEqual([start, start + 61 * 60_000])
  })

  it('serves the workspace when recording member activity fails', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-member-activity-failure-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    vi.spyOn(DrizzleRepository.prototype, 'recordMemberActivity').mockRejectedValue(new Error('database or disk is full'))
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'owner@example.com', 'Owner')

    await expect(instance.workspace(headers)).resolves.toMatchObject({ identity: { email: 'owner@example.com' } })
  })

  it('does not record member activity for impersonated sessions', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-member-activity-impersonation-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const superAdminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const { withAuthProvisioning } = await import('./authInvite')
    const created = await withAuthProvisioning(() =>
      instance.auth.api.createUser({
        body: { email: 'maker@example.com', password: 'password1234', name: 'Maker' },
        headers: superAdminHeaders,
      }),
    )
    const impersonated = await instance.auth.api.impersonateUser({
      body: { userId: created.user.id },
      headers: superAdminHeaders,
      returnHeaders: true,
    })
    const runtime = await instance.workspace(new Headers({ cookie: sessionCookies(impersonated.headers) }))

    expect(await runtime.repository.listMemberActivity()).toEqual([])
  })

  it('deletes an owned workspace, its records, and local files before activating the remaining workspace', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-workspace-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = new Headers({
      cookie: signup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    const primary = await instance.workspace(headers)
    const secondary = await instance.createWorkspace(headers, 'Second farm')
    await instance.setActiveWorkspace(primary.workspace.id, headers)
    const requestId = await primary.repository.createRequest({
      name: 'Delete me',
      fileName: 'delete-me.stl',
      filePath: 'todo/delete-me.stl',
      quantity: 1,
      ownerUserId: primary.identity.id,
    })
    await primary.assets.write('todo/delete-me.stl', new Uint8Array([1, 2, 3]))
    const primaryStorage = path.join(process.env.PRINTS_DIR, primary.workspace.id)

    await expect(instance.deleteWorkspace(headers, primary.workspace.slug, primary.workspace.name)).resolves.toMatchObject({
      id: secondary.id,
    })
    expect(await instance.repository.workspaceById(primary.workspace.id)).toBeUndefined()
    expect(await (await instance.repository.scoped(primary.workspace.id)).getRequest(requestId)).toBeUndefined()
    await expect(fs.promises.stat(primaryStorage)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(instance.workspace(headers)).resolves.toMatchObject({ workspace: { id: secondary.id } })
    expect(await instance.repository.listWorkspacesForUser(primary.identity.id)).toEqual([expect.objectContaining({ id: secondary.id })])
  })

  it('rejects a mismatched workspace name and protects the only workspace', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-last-workspace-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = new Headers({
      cookie: signup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    const workspace = await instance.workspace(headers)

    await expect(instance.deleteWorkspace(headers, workspace.workspace.slug, 'Wrong name')).rejects.toMatchObject({ status: 400 })
    await expect(instance.deleteWorkspace(headers, workspace.workspace.slug, workspace.workspace.name)).rejects.toMatchObject({
      status: 409,
    })
  })

  it('deletes a managed workspace before clearing its prefix and retries failed cleanup on startup', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-managed-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_BUCKET', 'models')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_ENDPOINT', 'https://storage.example.com')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_ACCESS_KEY_ID', 'access')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_SECRET_ACCESS_KEY', 'secret')
    const { S3AssetStore } = await import('../adapters/s3')
    vi.spyOn(S3AssetStore.prototype, 'initialize').mockResolvedValue(undefined)
    vi.spyOn(S3AssetStore.prototype, 'writable').mockResolvedValue(undefined)
    vi.spyOn(S3AssetStore.prototype, 'inventory').mockResolvedValue({ files: 0, folders: 0, bytes: 0, entries: [], truncated: false })
    vi.spyOn(S3AssetStore.prototype, 'sweepTrash').mockResolvedValue(undefined)
    const clear = vi.spyOn(S3AssetStore.prototype, 'clear').mockRejectedValueOnce(new Error('R2 unavailable')).mockResolvedValue(undefined)
    const { app, resetApp } = await import('./app')
    let instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'managed-owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = new Headers({
      cookie: signup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    const primary = await instance.workspace(headers)
    const secondary = await instance.createWorkspace(headers, 'BYO workspace')
    const { encryptSetting } = await import('./integrations')
    await primary.repository.setSettings({ storageEncrypted: encryptSetting({ adapter: 'managed' }) }, ['storage'])
    await primary.repository.claimManagedStorage(primary.identity.id, 1)
    await resetApp()
    instance = await app()

    await expect(instance.deleteWorkspace(headers, primary.workspace.slug, primary.workspace.name)).resolves.toMatchObject({
      id: secondary.id,
    })
    expect(await instance.repository.workspaceById(primary.workspace.id)).toBeUndefined()
    expect(await (await instance.repository.scoped(secondary.id)).managedStorageEligible(primary.identity.id, 1)).toBe(true)
    expect(await instance.repository.managedStorageDeletionQueue()).toEqual([primary.workspace.id])

    await resetApp()
    instance = await app()

    expect(clear).toHaveBeenCalledTimes(2)
    expect(await instance.repository.managedStorageDeletionQueue()).toEqual([])
  })

  it('does not clear managed storage when workspace deletion fails', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-rejected-managed-delete-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_BUCKET', 'models')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_ENDPOINT', 'https://storage.example.com')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_ACCESS_KEY_ID', 'access')
    vi.stubEnv('STLQUEST_HOSTED_STORAGE_SECRET_ACCESS_KEY', 'secret')
    const { S3AssetStore } = await import('../adapters/s3')
    vi.spyOn(S3AssetStore.prototype, 'initialize').mockResolvedValue(undefined)
    vi.spyOn(S3AssetStore.prototype, 'writable').mockResolvedValue(undefined)
    vi.spyOn(S3AssetStore.prototype, 'inventory').mockResolvedValue({ files: 1, folders: 0, bytes: 4, entries: [], truncated: false })
    vi.spyOn(S3AssetStore.prototype, 'sweepTrash').mockResolvedValue(undefined)
    const clear = vi.spyOn(S3AssetStore.prototype, 'clear').mockResolvedValue(undefined)
    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'rejected-delete@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = new Headers({
      cookie: signup.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
    const primary = await instance.workspace(headers)
    await instance.createWorkspace(headers, 'Remaining workspace')
    const { encryptSetting } = await import('./integrations')
    await primary.repository.setSettings({ storageEncrypted: encryptSetting({ adapter: 'managed' }) }, ['storage'])
    await primary.repository.claimManagedStorage(primary.identity.id, 1)
    vi.spyOn(instance.auth.api, 'deleteOrganization').mockRejectedValueOnce(new Error('database unavailable'))

    await expect(instance.deleteWorkspace(headers, primary.workspace.slug, primary.workspace.name)).rejects.toThrow('database unavailable')

    expect(clear).not.toHaveBeenCalled()
    expect(await instance.repository.workspaceById(primary.workspace.id)).toBeDefined()
  })

  it('makes a print’s refused files again only once the managed workspace has room for them', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-full-managed-storage-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    await stubManagedStorage()
    const { S3AssetStore } = await import('../adapters/s3')
    const { MANAGED_STORAGE_QUOTA_BYTES } = await import('./managedStorage')
    const usage = { files: 1, folders: 0, bytes: MANAGED_STORAGE_QUOTA_BYTES, entries: [], truncated: false }
    vi.spyOn(S3AssetStore.prototype, 'inventory').mockResolvedValue(usage)
    vi.spyOn(S3AssetStore.prototype, 'removeEmptyDirectory').mockResolvedValue(true)
    const model = 'solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 9 0 0\nvertex 0 9 0\nendloop\nendfacet\nendsolid a\n'
    const read = vi
      .spyOn(S3AssetStore.prototype, 'read')
      .mockImplementation(async () => ({ stream: new Blob([model]).stream(), size: model.length }))
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'full-owner@example.com', 'Owner')
    const { id: workspaceId, slug } = await instance.createWorkspace(headers, 'Full farm')
    const { encryptSetting } = await import('./integrations')
    const repository = await instance.repository.scoped(workspaceId)
    const ownerUserId = (await repository.workspaceOwnerId())!
    await repository.setSettings({ storageEncrypted: encryptSetting({ adapter: 'managed' }) }, ['storage'])
    await repository.claimManagedStorage(ownerUserId, 1)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const runtime = await instance.workspace(headers, slug)
      expect(runtime.storageReady).toBe(true)
      const id = await repository.createRequest({ name: 'A', fileName: 'a.stl', filePath: 'models/a.stl', quantity: 1, ownerUserId })
      await runtime.assetQueue.enqueue(id)
      await runtime.assetQueue.idle()
      expect(read).toHaveBeenCalledTimes(1)

      const swept = vi.spyOn(runtime.assetQueue, 'recoverStorageFailures')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      await vi.waitFor(() => expect(swept).toHaveBeenCalled())
      await swept.mock.results[0]!.value
      await runtime.assetQueue.idle()
      expect(read).toHaveBeenCalledTimes(1)

      await repository.reconcileManagedStorageUsage(0)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      await vi.waitFor(async () => expect(await repository.getRequest(id)).toMatchObject({ hasThumbnail: true }))
      expect(read).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('frees the owner included storage usage when a managed workspace is deleted', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-managed-usage-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    await stubManagedStorage()
    vi.spyOn((await import('../adapters/s3')).S3AssetStore.prototype, 'clear').mockResolvedValue(undefined)
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'usage-owner@example.com', 'Owner')
    const primary = await instance.workspace(headers)
    await instance.createWorkspace(headers, 'Remaining workspace')
    const { encryptSetting } = await import('./integrations')
    await primary.repository.setSettings({ storageEncrypted: encryptSetting({ adapter: 'managed' }) }, ['storage'])
    await primary.repository.claimManagedStorage(primary.identity.id, 1)
    await primary.repository.reconcileManagedStorageUsage(1_000)

    await instance.deleteWorkspace(headers, primary.workspace.slug, primary.workspace.name)

    expect(await instance.repository.listAccounts()).toContainEqual(
      expect.objectContaining({ id: primary.identity.id, managedStorageUsedBytes: 0 }),
    )
  })

  it('counts an owner workspace deletion once in telemetry', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-workspace-telemetry-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'owner@example.com', 'Owner')
    const primary = await instance.workspace(headers)
    await instance.createWorkspace(headers, 'Second farm')
    const capture = vi.spyOn(instance.telemetry, 'capture')

    await instance.deleteWorkspace(headers, primary.workspace.slug, primary.workspace.name)

    expect(capture.mock.calls.filter(([, event]) => event === 'workspace_deleted')).toEqual([
      [primary.identity.id, 'workspace_deleted', { deleted_by: 'owner' }],
    ])
  })

  it('refuses an owner workspace deletion while a storage migration pauses file changes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-owner-delete-during-migration-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const headers = await signUp(instance, 'owner@example.com', 'Owner')
    const primary = await instance.workspace(headers)
    await instance.createWorkspace(headers, 'Second farm')

    await primary.storageMigration.withAssetsLocked(async () => {
      await expect(instance.deleteWorkspace(headers, primary.workspace.slug, primary.workspace.name)).rejects.toMatchObject({ status: 423 })
    })

    expect(await instance.repository.workspaceById(primary.workspace.id)).toBeDefined()
  })

  it('lets an owner delete a personal workspace named after a very long user name', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-long-workspace-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const { workspaceNameConfirmationSchema } = await import('./schemas')
    const instance = await app()
    const headers = await signUp(instance, 'long@example.com', 'L'.repeat(300))
    const session = await instance.auth.api.getSession({ headers })
    // Test mode would otherwise join the shared test workspace instead of naming a personal one.
    vi.stubEnv('NODE_ENV', 'production')
    const personal = (await instance.repository.ensurePersonalWorkspace(session!.user))!
    vi.unstubAllEnvs()
    await instance.createWorkspace(headers, 'Second farm')
    const confirmation = workspaceNameConfirmationSchema.parse(personal.name)

    await instance.deleteWorkspace(headers, personal.slug, confirmation)

    expect(await instance.repository.workspaceById(personal.id)).toBeUndefined()
  })

  describe('super admin workspace deletion', () => {
    // Test mode shares one workspace between every account, so the maker gets a personal workspace of their own.
    async function superAdminAndMaker() {
      const { app } = await import('./app')
      const instance = await app()
      const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
      const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
      const shared = await instance.workspace(makerHeaders)
      const farm = await instance.createWorkspace(makerHeaders, 'Maker farm')
      await instance.repository.setPersonalWorkspace(shared.identity.id, farm.id)
      await instance.repository.database
        .delete(member)
        .where(and(eq(member.userId, shared.identity.id), eq(member.organizationId, shared.workspace.id)))
        .run()
      const maker = await instance.workspace(makerHeaders, farm.slug)
      return { instance, adminHeaders, makerHeaders, maker }
    }

    beforeEach(async () => {
      temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-admin-delete-workspace-'))
      process.env.DATA_DIR = path.join(temporary, 'data')
      process.env.PRINTS_DIR = path.join(temporary, 'prints')
    })

    it('lets a super admin add an existing account without changing existing roles or other workspaces', async () => {
      const { instance, adminHeaders, makerHeaders, maker } = await superAdminAndMaker()
      const actor = await instance.requireIdentity(adminHeaders)
      const another = await instance.createWorkspace(makerHeaders, 'Unrelated farm')
      await instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, actor.id, 'admin')
      expect(
        (await instance.repository.listWorkspacesForUser(actor.id)).find((workspace) => workspace.id === maker.workspace.id)?.role,
      ).toBe('admin')
      expect((await instance.repository.listWorkspacesForUser(actor.id)).some((workspace) => workspace.id === another.id)).toBe(false)
      await instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, maker.identity.id, 'member')
      expect((await maker.repository.listUsers()).find((account) => account.id === maker.identity.id)?.workspaceRole).toBe('owner')
      await instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, actor.id, 'member')
      expect((await maker.repository.listUsers()).filter((account) => account.id === actor.id)).toHaveLength(1)
      expect((await maker.repository.listUsers()).find((account) => account.id === actor.id)?.workspaceRole).toBe('admin')
    })

    it('rejects direct additions by non-super admins and additions to missing accounts or workspaces', async () => {
      const { instance, adminHeaders, makerHeaders, maker } = await superAdminAndMaker()
      await expect(
        instance.addWorkspaceMemberAsSuperAdmin(makerHeaders, maker.workspace.id, maker.identity.id, 'member'),
      ).rejects.toMatchObject({ status: 403 })
      await expect(
        instance.addWorkspaceMemberAsSuperAdmin(new Headers(), maker.workspace.id, maker.identity.id, 'member'),
      ).rejects.toMatchObject({ status: 401 })
      await expect(instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, 'missing', maker.identity.id, 'member')).rejects.toMatchObject({
        status: 404,
      })
      await expect(instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, 'missing', 'member')).rejects.toMatchObject({
        status: 404,
      })
    })

    it('removes a member only from the selected workspace and rejects unauthorized removals', async () => {
      const { instance, adminHeaders, makerHeaders, maker } = await superAdminAndMaker()
      const guestHeaders = await signUp(instance, 'guest@example.com', 'Guest')
      const guest = await instance.requireIdentity(guestHeaders)
      const another = await instance.createWorkspace(makerHeaders, 'Another farm')
      await instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, guest.id, 'member')
      await instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, another.id, guest.id, 'admin')
      await expect(instance.removeWorkspaceMemberAsSuperAdmin(makerHeaders, maker.workspace.id, guest.id)).rejects.toMatchObject({
        status: 403,
      })
      await expect(instance.removeWorkspaceMemberAsSuperAdmin(new Headers(), maker.workspace.id, guest.id)).rejects.toMatchObject({
        status: 401,
      })
      await expect(instance.removeWorkspaceMemberAsSuperAdmin(adminHeaders, 'missing', guest.id)).rejects.toMatchObject({ status: 404 })
      await expect(instance.removeWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, maker.identity.id)).rejects.toMatchObject({
        status: 409,
      })
      await instance.removeWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, guest.id)
      expect((await instance.repository.listWorkspacesForUser(guest.id)).some((workspace) => workspace.id === maker.workspace.id)).toBe(
        false,
      )
      expect((await instance.repository.listWorkspacesForUser(guest.id)).find((workspace) => workspace.id === another.id)?.role).toBe(
        'admin',
      )
      await expect(instance.workspace(guestHeaders, maker.workspace.slug)).rejects.toMatchObject({ status: 404 })
      const actor = await instance.requireIdentity(adminHeaders)
      await instance.addWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, actor.id, 'admin')
      await expect(instance.removeWorkspaceMemberAsSuperAdmin(adminHeaders, maker.workspace.id, actor.id)).rejects.toMatchObject({
        status: 409,
      })
    })

    it('deletes another user workspace with its records and local files', async () => {
      const { instance, adminHeaders, maker } = await superAdminAndMaker()
      const requestId = await maker.repository.createRequest({
        name: 'Delete me',
        fileName: 'delete-me.stl',
        filePath: 'todo/delete-me.stl',
        quantity: 1,
        ownerUserId: maker.identity.id,
      })
      await maker.assets.write('todo/delete-me.stl', new Uint8Array([1, 2, 3]))

      await instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, maker.workspace.name)

      expect(await instance.repository.workspaceById(maker.workspace.id)).toBeUndefined()
      expect(await (await instance.repository.scoped(maker.workspace.id)).getRequest(requestId)).toBeUndefined()
      await expect(fs.promises.stat(path.join(process.env.PRINTS_DIR!, maker.workspace.id))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('refuses a workspace deletion from someone who is not a super admin', async () => {
      const { instance, adminHeaders, makerHeaders } = await superAdminAndMaker()
      const admin = await instance.workspace(adminHeaders)

      await expect(instance.deleteWorkspaceAsSuperAdmin(makerHeaders, admin.workspace.id, admin.workspace.name)).rejects.toMatchObject({
        status: 403,
      })
      expect(await instance.repository.workspaceById(admin.workspace.id)).toBeDefined()
    })

    it('refuses a workspace name that does not match', async () => {
      const { instance, adminHeaders, maker } = await superAdminAndMaker()

      await expect(instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, 'Wrong name')).rejects.toMatchObject({
        status: 400,
      })
      expect(await instance.repository.workspaceById(maker.workspace.id)).toBeDefined()
    })

    it('answers 404 for a workspace that does not exist', async () => {
      const { instance, adminHeaders } = await superAdminAndMaker()

      await expect(instance.deleteWorkspaceAsSuperAdmin(adminHeaders, 'missing', 'Missing')).rejects.toMatchObject({ status: 404 })
    })

    it('refuses while a storage migration pauses file changes in the workspace', async () => {
      const { instance, adminHeaders, maker } = await superAdminAndMaker()

      await maker.storageMigration.withAssetsLocked(async () => {
        await expect(instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, maker.workspace.name)).rejects.toMatchObject({
          status: 423,
        })
      })

      expect(await instance.repository.workspaceById(maker.workspace.id)).toBeDefined()
    })

    it('gives a member left without a workspace a new personal workspace', async () => {
      const { instance, adminHeaders, makerHeaders, maker } = await superAdminAndMaker()

      await instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, maker.workspace.name)

      const replacement = await instance.workspace(makerHeaders)
      expect(replacement.workspace.id).not.toBe(maker.workspace.id)
    })

    it('moves the personal workspace to another workspace the owner owns', async () => {
      const { instance, adminHeaders, makerHeaders, maker } = await superAdminAndMaker()
      const farm = await instance.createWorkspace(makerHeaders, 'Second farm')

      await instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, maker.workspace.name)

      expect(await instance.repository.isPersonalWorkspace(maker.identity.id, farm.id)).toBe(true)
    })

    it('tells connected members the workspace was deleted', async () => {
      const { CentrifugoPublisher } = await import('./realtimePublisher')
      const publish = vi.spyOn(CentrifugoPublisher.prototype, 'publish')
      const { instance, adminHeaders, maker } = await superAdminAndMaker()

      await instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, maker.workspace.name)

      expect(publish.mock.lastCall?.slice(0, 2)).toEqual([`workspace:${maker.workspace.id}`, { event: 'workspace.deleted' }])
    })

    it('records the deletion as made by a super admin', async () => {
      const { instance, adminHeaders, maker } = await superAdminAndMaker()
      const admin = await instance.workspace(adminHeaders)
      const capture = vi.spyOn(instance.telemetry, 'capture')

      await instance.deleteWorkspaceAsSuperAdmin(adminHeaders, maker.workspace.id, maker.workspace.name)

      expect(capture).toHaveBeenCalledWith(admin.identity.id, 'workspace_deleted', { deleted_by: 'super_admin' })
    })
  })

  it('deletes an account with its owned requests and the workspaces where it is the only member', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-account-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    const admin = await instance.workspace(adminHeaders)
    const adminFarm = await instance.createWorkspace(adminHeaders, 'Admin farm')
    const maker = await instance.workspace(makerHeaders)
    const makerFarm = await instance.createWorkspace(makerHeaders, 'Maker farm')
    await instance.repository.database
      .insert(member)
      .values({ id: 'maker-in-admin-farm', organizationId: adminFarm.id, userId: maker.identity.id, role: 'member', createdAt: new Date() })
      .run()
    const sharedRequestId = await (
      await instance.repository.scoped(adminFarm.id)
    ).createRequest({
      name: 'Shared',
      fileName: 'shared.stl',
      filePath: 'todo/shared.stl',
      quantity: 1,
      ownerUserId: maker.identity.id,
    })
    await (await instance.workspace(makerHeaders, makerFarm.slug)).assets.write('todo/own.stl', new Uint8Array([1, 2, 3]))
    const makerStorage = path.join(process.env.PRINTS_DIR, makerFarm.id)

    const capture = vi.spyOn(instance.telemetry, 'capture')

    await expect(instance.deleteAccount(adminHeaders, admin.identity.id)).rejects.toThrow()
    await expect(instance.deleteAccount(adminHeaders, maker.identity.id)).resolves.toEqual({ deletedWorkspaceCount: 1 })

    expect(capture.mock.calls.filter(([, event]) => event === 'account_deleted')).toEqual([
      [admin.identity.id, 'account_deleted', { deleted_by: 'super_admin', deleted_workspace_count: 1 }],
    ])
    expect(await instance.repository.workspaceById(makerFarm.id)).toBeUndefined()
    await expect(fs.promises.stat(makerStorage)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await (await instance.repository.scoped(adminFarm.id)).getRequest(sharedRequestId)).toBeUndefined()
    expect(await instance.repository.workspaceById(adminFarm.id)).toBeDefined()
    expect(await instance.repository.workspaceById(maker.workspace.id)).toBeDefined()
    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.identity.id }))
  })

  /** A member whose account owns a print of their own and one a farm's store order made, whose model copy `beginCopy` starts. */
  async function memberWithStoreOrder() {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-during-copy-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    const maker = await instance.workspace(makerHeaders)
    const farmerHeaders = await signUp(instance, 'farmer@example.com', 'Farmer')
    const { slug } = await instance.createWorkspace(farmerHeaders, 'Farm')
    // The farm runs before the copy begins, so its start does not replay the copy.
    const { repository: farm } = await instance.workspace(farmerHeaders, slug)
    const print = { quantity: 1, ownerUserId: maker.identity.id, sourceUrl: 'https://example.com/dragon' }
    const own = await maker.repository.createRequest({ name: 'Own', ...print })
    const requestId = await farm.createRequest({ name: 'Ordered', ...print })
    const beginCopy = async () =>
      await farm.beginOperation('copy', {
        kind: 'copyModel',
        requestId,
        sourceRequestId: 'dragon',
        sourcePath: 'models/dragon.stl',
        destinationPath: createAssetKey(requestId, 'dragon.stl'),
        fileName: 'dragon.stl',
      })
    return { instance, adminHeaders, makerHeaders, maker, farm, own, requestId, beginCopy }
  }

  it('refuses to delete an account while a store copy for one of its prints runs, before it changes anything', async () => {
    const { instance, adminHeaders, maker, farm, own, beginCopy } = await memberWithStoreOrder()
    await beginCopy()
    const handOver = vi.spyOn(instance.repository, 'handOverManagedStorage')

    await expect(instance.deleteAccount(adminHeaders, maker.identity.id)).rejects.toMatchObject({ status: 423 })

    expect(handOver).not.toHaveBeenCalled()
    expect(await maker.repository.getRequest(own)).toBeDefined()
    expect(await farm.listOperations()).toHaveLength(1)
  })

  it.each([
    ['its subscription is cancelled', 'listBillableSubscriptions'],
    ['its storage is handed over', 'handOverManagedStorage'],
  ] as const)('finishes deleting an account when a store copy for one of its prints begins as %s', async (_, step) => {
    const { instance, makerHeaders, maker, farm, requestId, beginCopy } = await memberWithStoreOrder()
    const original = instance.repository[step].bind(instance.repository) as (...args: unknown[]) => Promise<never>
    vi.spyOn(instance.repository, step).mockImplementationOnce(async (...args: unknown[]) => {
      await beginCopy()
      return await original(...args)
    })

    await instance.deleteOwnAccount(makerHeaders)

    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.identity.id }))
    expect(await farm.getRequest(requestId)).toBeUndefined()
    expect(await farm.listOperations()).toEqual([])
  })

  it('refuses to delete the only owner of a workspace that has other members', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-sole-owner-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const ownerHeaders = await signUp(instance, 'owner@example.com', 'Owner')
    const requesterHeaders = await signUp(instance, 'requester@example.com', 'Requester')
    await instance.workspace(adminHeaders)
    const owner = await instance.workspace(ownerHeaders)
    const ownerFarm = await instance.createWorkspace(ownerHeaders, 'Owner farm')
    const requester = await instance.workspace(requesterHeaders)
    await instance.repository.database
      .insert(member)
      .values({
        id: 'requester-in-owner-farm',
        organizationId: ownerFarm.id,
        userId: requester.identity.id,
        role: 'member',
        createdAt: new Date(),
      })
      .run()

    await expect(instance.deleteAccount(adminHeaders, owner.identity.id)).rejects.toMatchObject({ status: 409 })
    await expect(instance.auth.api.removeUser({ body: { userId: owner.identity.id }, headers: adminHeaders })).rejects.toMatchObject({
      statusCode: 409,
    })

    expect(await instance.repository.workspaceById(ownerFarm.id)).toBeDefined()
    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: owner.identity.id }))
    expect(await instance.repository.listWorkspacesForUser(requester.identity.id)).toContainEqual(
      expect.objectContaining({ id: ownerFarm.id }),
    )
  })

  it('refuses to delete a user whose subscription can still be billed', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-subscriber-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const subscriberHeaders = await signUp(instance, 'subscriber@example.com', 'Subscriber')
    await instance.workspace(adminHeaders)
    const subscriber = await instance.workspace(subscriberHeaders)
    const now = new Date()
    await instance.repository.database
      .insert(subscription)
      .values({
        id: 'subscriber-plan',
        plan: 'supporter',
        referenceId: subscriber.identity.id,
        status: 'past_due',
        createdAt: now,
        updatedAt: now,
      })
      .run()

    await expect(instance.deleteAccount(adminHeaders, subscriber.identity.id)).rejects.toMatchObject({ status: 409 })
    expect(await instance.auth.api.getSession({ headers: subscriberHeaders })).toMatchObject({ user: { id: subscriber.identity.id } })
  })

  it('deletes a user whose subscription has been cancelled', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-former-subscriber-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const formerHeaders = await signUp(instance, 'former@example.com', 'Former')
    await instance.workspace(adminHeaders)
    const former = await instance.workspace(formerHeaders)
    await instance.createWorkspace(formerHeaders, 'Former farm')
    const now = new Date()
    await instance.repository.database
      .insert(subscription)
      .values({ id: 'former-plan', plan: 'supporter', referenceId: former.identity.id, status: 'canceled', createdAt: now, updatedAt: now })
      .run()

    await expect(instance.deleteAccount(adminHeaders, former.identity.id)).resolves.toEqual({ deletedWorkspaceCount: 1 })
  })

  it('lets a signed-in user delete their own account and the workspaces only they use', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-own-account-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    await instance.workspace(adminHeaders)
    const maker = await instance.workspace(makerHeaders)
    const makerFarm = await instance.createWorkspace(makerHeaders, 'Maker farm')

    expect(await instance.accountDeletionPreview(makerHeaders)).toEqual({
      deletedWorkspaces: ['Maker farm'],
      blockingWorkspaces: [],
      lastSuperAdmin: false,
      cancelsSubscription: false,
    })
    const capture = vi.spyOn(instance.telemetry, 'capture')

    await expect(instance.deleteOwnAccount(makerHeaders)).resolves.toEqual({ deletedWorkspaceCount: 1 })

    expect(capture.mock.calls.filter(([, event]) => event === 'account_deleted')).toEqual([
      [maker.identity.id, 'account_deleted', { deleted_by: 'self', deleted_workspace_count: 1 }],
    ])
    expect(await instance.repository.workspaceById(makerFarm.id)).toBeUndefined()
    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.identity.id }))
    expect(await instance.auth.api.getSession({ headers: makerHeaders })).toBeNull()
  })

  it('keeps the only super admin from deleting their account while other accounts remain', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-own-last-super-admin-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    await signUp(instance, 'maker@example.com', 'Maker')
    const admin = await instance.workspace(adminHeaders)
    expect(admin.identity.superAdmin).toBe(true)

    expect(await instance.accountDeletionPreview(adminHeaders)).toMatchObject({ lastSuperAdmin: true })
    const refusal = async () => {
      const response = await instance.deleteOwnAccount(adminHeaders).catch((error: unknown) => error)
      return response instanceof Response ? { status: response.status, message: await response.text() } : response
    }
    expect(await refusal()).toEqual({ status: 409, message: expect.stringContaining('Delete the other users first') })
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    expect(await refusal()).toEqual({ status: 409, message: expect.stringContaining('Make someone else a super admin first') })
    vi.stubEnv('STLQUEST_HOSTED', 'false')

    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: admin.identity.id, role: 'super_admin' }))
    expect(await instance.auth.api.getSession({ headers: adminHeaders })).toMatchObject({ user: { id: admin.identity.id } })
  })

  it('shows the owner of a shared workspace what blocks deleting their account, and deletes nothing', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-own-shared-owner-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const ownerHeaders = await signUp(instance, 'owner@example.com', 'Owner')
    const requesterHeaders = await signUp(instance, 'requester@example.com', 'Requester')
    await instance.workspace(adminHeaders)
    const owner = await instance.workspace(ownerHeaders)
    const ownerFarm = await instance.createWorkspace(ownerHeaders, 'Owner farm')
    await instance.createWorkspace(ownerHeaders, 'Solo farm')
    const requester = await instance.workspace(requesterHeaders)
    await instance.repository.database
      .insert(member)
      .values({
        id: 'requester-in-owner-farm',
        organizationId: ownerFarm.id,
        userId: requester.identity.id,
        role: 'member',
        createdAt: new Date(),
      })
      .run()

    expect(await instance.accountDeletionPreview(ownerHeaders)).toEqual({
      deletedWorkspaces: ['Solo farm'],
      blockingWorkspaces: ['Owner farm'],
      lastSuperAdmin: false,
      cancelsSubscription: false,
    })
    await expect(instance.deleteOwnAccount(ownerHeaders)).rejects.toMatchObject({ status: 409 })

    expect(await instance.repository.workspaceById(ownerFarm.id)).toBeDefined()
    expect(await instance.auth.api.getSession({ headers: ownerHeaders })).toMatchObject({ user: { id: owner.identity.id } })
  })

  it('refuses to delete the account of a user a super admin is impersonating', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-own-impersonated-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const superAdminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    await instance.workspace(superAdminHeaders)
    const maker = await instance.workspace(makerHeaders)
    const impersonated = await instance.auth.api.impersonateUser({
      body: { userId: maker.identity.id },
      headers: superAdminHeaders,
      returnHeaders: true,
    })

    await expect(instance.deleteOwnAccount(new Headers({ cookie: sessionCookies(impersonated.headers) }))).rejects.toMatchObject({
      status: 403,
    })

    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: maker.identity.id }))
  })

  describe('with Stripe billing', () => {
    const cancelledInStripe: string[] = []
    let stripeFails = false
    let stripeFailsFor: string | undefined

    beforeEach(() => {
      cancelledInStripe.length = 0
      stripeFails = false
      stripeFailsFor = undefined
      vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_secret')
      vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_secret')
      vi.stubEnv('STRIPE_SUPPORTER_PRICE_ID', 'price_supporter')
      vi.stubEnv('STRIPE_PRO_PRICE_ID', 'price_pro')
      // Stripe is the one dependency a test cannot run; this stands in for its subscriptions API.
      vi.doMock('stripe', () => ({
        Stripe: class {
          subscriptions = {
            cancel: async (id: string) => {
              if (stripeFails || id === stripeFailsFor) throw new Error('Stripe is unreachable')
              cancelledInStripe.push(id)
              return { id, status: 'canceled' }
            },
          }
        },
      }))
    })

    afterEach(() => vi.doUnmock('stripe'))

    async function subscriber(slug: string) {
      temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), `stlquest-app-${slug}-`))
      vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
      vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
      await stubManagedStorage()
      const { app } = await import('./app')
      const instance = await app()
      const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
      const subscriberHeaders = await signUp(instance, 'subscriber@example.com', 'Subscriber')
      await instance.workspace(adminHeaders)
      const { identity } = await instance.workspace(subscriberHeaders)
      const now = new Date()
      await instance.repository.database
        .insert(subscription)
        .values({
          id: 'subscriber-plan',
          plan: 'supporter',
          referenceId: identity.id,
          stripeSubscriptionId: 'sub_supporter',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run()
      return { instance, headers: subscriberHeaders, identity }
    }

    it('cancels an active subscription at once when a paying user deletes their own account', async () => {
      const { instance, headers, identity } = await subscriber('delete-own-subscriber')

      expect(await instance.accountDeletionPreview(headers)).toMatchObject({ cancelsSubscription: true })
      await expect(instance.deleteOwnAccount(headers)).resolves.toMatchObject({ deletedWorkspaceCount: expect.any(Number) })

      expect(cancelledInStripe).toEqual(['sub_supporter'])
      expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: identity.id }))
      expect(await instance.repository.hasBillableSubscription(identity.id)).toBe(false)
    })

    it('keeps a plan Stripe already cancelled from looking billable when a later cancellation fails', async () => {
      const { instance, headers, identity } = await subscriber('delete-own-subscriber-partial-cancel')
      const now = new Date()
      await instance.repository.database
        .insert(subscription)
        .values({
          id: 'subscriber-pro',
          plan: 'pro',
          referenceId: identity.id,
          stripeSubscriptionId: 'sub_pro',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run()
      stripeFailsFor = 'sub_pro'

      await expect(instance.deleteOwnAccount(headers)).rejects.toMatchObject({ status: 502 })

      expect(await instance.repository.listBillableSubscriptions(identity.id)).toEqual([
        { id: 'subscriber-pro', stripeSubscriptionId: 'sub_pro' },
      ])
    })

    it('deletes nothing and keeps the user signed in when Stripe cannot cancel the subscription', async () => {
      const { instance, headers, identity } = await subscriber('delete-own-subscriber-stripe-down')
      stripeFails = true

      const capture = vi.spyOn(instance.telemetry, 'capture')

      await expect(instance.deleteOwnAccount(headers)).rejects.toMatchObject({ status: 502 })

      expect(capture.mock.calls.filter(([, event]) => event === 'account_deleted')).toEqual([])

      expect(await instance.auth.api.getSession({ headers })).toMatchObject({ user: { id: identity.id } })
      expect(await instance.repository.hasBillableSubscription(identity.id)).toBe(true)
    })
  })

  it('keeps included storage working in a surviving co-owned workspace after deleting the account that claimed it', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-entitled-co-owner-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    await stubManagedStorage()
    const { app, resetApp } = await import('./app')
    let instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const claimerHeaders = await signUp(instance, 'claimer@example.com', 'Claimer')
    const coOwnerHeaders = await signUp(instance, 'co-owner@example.com', 'Co-owner')
    const admin = await instance.workspace(adminHeaders)
    await instance.repository.database.update(user).set({ role: 'super_admin' }).where(eq(user.id, admin.identity.id)).run()
    const claimer = await instance.workspace(claimerHeaders)
    const coOwner = await instance.workspace(coOwnerHeaders)
    const shared = await sharedManagedWorkspace(instance, { headers: claimerHeaders, id: claimer.identity.id }, coOwner.identity.id)
    await resetApp()
    instance = await app()

    await instance.deleteAccount(adminHeaders, claimer.identity.id)

    await expect(
      (await instance.workspace(coOwnerHeaders, shared.slug)).assets.write('todo/kept.stl', new Uint8Array([1, 2, 3])),
    ).resolves.toBeUndefined()
  })

  it('refuses to delete an account whose included storage no remaining owner has room to take over', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-entitled-full-co-owner-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    await stubManagedStorage()
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const claimerHeaders = await signUp(instance, 'claimer@example.com', 'Claimer')
    const coOwnerHeaders = await signUp(instance, 'co-owner@example.com', 'Co-owner')
    const admin = await instance.workspace(adminHeaders)
    await instance.repository.database.update(user).set({ role: 'super_admin' }).where(eq(user.id, admin.identity.id)).run()
    const claimer = await instance.workspace(claimerHeaders)
    const coOwner = await instance.workspace(coOwnerHeaders)
    await sharedManagedWorkspace(instance, { headers: claimerHeaders, id: claimer.identity.id }, coOwner.identity.id)
    for (const name of ['First', 'Second', 'Third']) {
      const owned = await instance.repository.createWorkspace({ id: coOwner.identity.id }, name)
      await (await instance.repository.scoped(owned.id)).claimManagedStorage(coOwner.identity.id, 3)
    }

    await expect(instance.deleteAccount(adminHeaders, claimer.identity.id)).rejects.toMatchObject({ status: 409 })
  })

  it('deletes nothing and keeps the user signed in while a storage migration pauses file changes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-delete-during-migration-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    const shared = await instance.workspace(adminHeaders)
    const maker = await instance.workspace(makerHeaders)
    const makerFarm = await instance.createWorkspace(makerHeaders, 'Maker farm')
    const requestId = await (
      await instance.repository.scoped(makerFarm.id)
    ).createRequest({ name: 'Own', fileName: 'own.stl', filePath: 'todo/own.stl', quantity: 1, ownerUserId: maker.identity.id })

    await shared.storageMigration.withAssetsLocked(async () => {
      await expect(instance.deleteAccount(adminHeaders, maker.identity.id)).rejects.toMatchObject({ status: 423 })
    })

    expect(await instance.auth.api.getSession({ headers: makerHeaders })).toMatchObject({ user: { id: maker.identity.id } })
    expect(await (await instance.repository.scoped(makerFarm.id)).getRequest(requestId)).toBeDefined()
    expect(await instance.repository.workspaceById(makerFarm.id)).toBeDefined()
  })

  it('answers a direct remove-user call with 423 while a storage migration pauses file changes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-remove-user-during-migration-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    const shared = await instance.workspace(adminHeaders)
    const maker = await instance.workspace(makerHeaders)

    const response = await shared.storageMigration.withAssetsLocked(
      async () =>
        await instance.auth.handler(
          new Request('http://localhost/api/auth/admin/remove-user', {
            method: 'POST',
            headers: { cookie: adminHeaders.get('cookie')!, origin: 'http://localhost', 'content-type': 'application/json' },
            body: JSON.stringify({ userId: maker.identity.id }),
          }),
        ),
    )

    expect(response.status).toBe(423)
  })
})

describe('Sign in with Apple accounts', () => {
  let temporary: string | undefined
  /** What Apple's revocation endpoint was sent, and whether the Apple link still held its token at that moment. */
  let revocations: { token: string; storedAtRevocation: boolean }[]
  let appleAnswer: 'confirms' | 'unavailable' | 'unknown-token'

  beforeEach(async () => {
    revocations = []
    appleAnswer = 'confirms'
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-app-apple-'))
    vi.stubEnv('DATA_DIR', path.join(temporary, 'data'))
    vi.stubEnv('PRINTS_DIR', path.join(temporary, 'prints'))
    vi.stubEnv('AUTH_APPLE_CLIENT_ID', 'quest.stl.web')
    vi.stubEnv('AUTH_APPLE_TEAM_ID', 'ABCDE12345')
    vi.stubEnv('AUTH_APPLE_KEY_ID', 'KEY1234567')
    vi.stubEnv(
      'AUTH_APPLE_PRIVATE_KEY',
      crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }),
    )
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await (await import('./app')).resetApp()
    vi.resetModules()
    if (temporary) await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  /** An app with an admin and a maker who linked Apple, and Apple's revocation endpoint standing by. */
  async function appleMember() {
    const { app } = await import('./app')
    const instance = await app()
    const adminHeaders = await signUp(instance, 'admin@example.com', 'Admin')
    const makerHeaders = await signUp(instance, 'maker@example.com', 'Maker')
    await instance.workspace(adminHeaders)
    const { identity } = await instance.workspace(makerHeaders)
    const context = await instance.auth.$context
    const { setTokenUtil } = await import('better-auth/oauth2')
    await context.internalAdapter.createAccount({
      userId: identity.id,
      providerId: 'apple',
      accountId: '001234.apple',
      accessToken: await setTokenUtil('apple-access', context as unknown as AuthContext),
      refreshToken: await setTokenUtil('apple-refresh', context as unknown as AuthContext),
    })
    const appleLink = async () =>
      await instance.repository.database
        .select({ refreshToken: accountTable.refreshToken, accessToken: accountTable.accessToken })
        .from(accountTable)
        .where(and(eq(accountTable.userId, identity.id), eq(accountTable.providerId, 'apple')))
        .get()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((input instanceof Request ? input.url : input.toString()) !== 'https://appleid.apple.com/auth/revoke')
          return new Response('not found', { status: 404 })
        const token = new URLSearchParams(init?.body as URLSearchParams).get('token')!
        revocations.push({ token, storedAtRevocation: Boolean((await appleLink())?.refreshToken) })
        if (appleAnswer === 'unavailable') return Response.json({ error: 'server_error' }, { status: 503 })
        if (appleAnswer === 'unknown-token') return Response.json({ error: 'invalid_grant' }, { status: 400 })
        return new Response(null, { status: 200 })
      }),
    )
    return { instance, adminHeaders, makerHeaders, maker: identity, appleLink }
  }

  it('revokes the Apple grant before a user’s own deletion removes their credentials', async () => {
    const { instance, makerHeaders, maker } = await appleMember()

    await expect(instance.deleteOwnAccount(makerHeaders)).resolves.toMatchObject({ deletedWorkspaceCount: expect.any(Number) })

    expect(revocations).toEqual([{ token: 'apple-refresh', storedAtRevocation: true }])
    expect(await instance.repository.database.select().from(accountTable).where(eq(accountTable.userId, maker.id)).all()).toEqual([])
    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.id }))
  })

  it('revokes the Apple grant before a super admin’s deletion removes the account’s credentials', async () => {
    const { instance, adminHeaders, maker } = await appleMember()

    await expect(instance.deleteAccount(adminHeaders, maker.id)).resolves.toMatchObject({ deletedWorkspaceCount: expect.any(Number) })

    expect(revocations).toEqual([{ token: 'apple-refresh', storedAtRevocation: true }])
    expect(await instance.repository.database.select().from(accountTable).where(eq(accountTable.userId, maker.id)).all()).toEqual([])
  })

  it('deletes nothing and keeps the user signed in when Apple does not confirm the revocation', async () => {
    const { instance, adminHeaders, makerHeaders, maker, appleLink } = await appleMember()
    appleAnswer = 'unavailable'

    await expect(instance.deleteOwnAccount(makerHeaders)).rejects.toMatchObject({ status: 502 })
    await expect(instance.deleteAccount(adminHeaders, maker.id)).rejects.toMatchObject({ status: 502 })

    expect(revocations).toHaveLength(2)
    expect(await appleLink()).toEqual({ refreshToken: expect.any(String), accessToken: expect.any(String) })
    expect(await instance.auth.api.getSession({ headers: makerHeaders })).toMatchObject({ user: { id: maker.id } })
  })

  it('deletes the account when Apple no longer knows its token, as after the Services ID changes', async () => {
    const { instance, makerHeaders, maker } = await appleMember()
    appleAnswer = 'unknown-token'

    await expect(instance.deleteOwnAccount(makerHeaders)).resolves.toMatchObject({ deletedWorkspaceCount: expect.any(Number) })

    expect(revocations).toHaveLength(1)
    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.id }))
  })

  it('signs the person out and forgets the Apple tokens when they stop using Apple with STL Quest', async () => {
    const { instance, makerHeaders, maker, appleLink } = await appleMember()

    await instance.appleAccountChanged({ type: 'consent-revoked', sub: '001234.apple' })

    expect(await instance.auth.api.getSession({ headers: makerHeaders })).toBeNull()
    expect(await appleLink()).toEqual({ refreshToken: null, accessToken: null })
    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: maker.id }))
    // Apple already ended the grant, so there is nothing left to revoke.
    expect(revocations).toEqual([])
  })

  it('removes a deleted Apple account’s link, keeping an account with another way in', async () => {
    const { instance, makerHeaders, maker, appleLink } = await appleMember()

    await instance.appleAccountChanged({ type: 'account-deleted', sub: '001234.apple' })

    expect(await appleLink()).toBeUndefined()
    expect(await instance.auth.api.getSession({ headers: makerHeaders })).toBeNull()
    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: maker.id }))
  })

  it('deletes the account a deleted Apple account was the only way into', async () => {
    const { instance, maker } = await appleMember()
    await instance.repository.database
      .delete(accountTable)
      .where(and(eq(accountTable.userId, maker.id), eq(accountTable.providerId, 'credential')))
      .run()

    const capture = vi.spyOn(instance.telemetry, 'capture')

    await instance.appleAccountChanged({ type: 'account-deleted', sub: '001234.apple' })

    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.id }))
    expect(revocations).toEqual([])
    expect(capture.mock.calls.filter(([, event]) => event === 'account_deleted')).toEqual([
      [maker.id, 'account_deleted', { deleted_by: 'apple', deleted_workspace_count: expect.any(Number) }],
    ])
  })

  it('keeps the account when its other sign-in method is switched off here, since an admin can switch it back on', async () => {
    const { instance, maker, appleLink } = await appleMember()
    await instance.repository.database
      .update(accountTable)
      .set({ providerId: 'google', accountId: 'google-subject' })
      .where(and(eq(accountTable.userId, maker.id), eq(accountTable.providerId, 'credential')))
      .run()

    await instance.appleAccountChanged({ type: 'account-deleted', sub: '001234.apple' })

    expect(await appleLink()).toBeUndefined()
    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: maker.id }))
  })

  it('keeps the Apple link for Apple’s next notice when a deletion check can only refuse for now', async () => {
    const { instance, makerHeaders, maker, appleLink } = await appleMember()
    await instance.repository.database
      .delete(accountTable)
      .where(and(eq(accountTable.userId, maker.id), eq(accountTable.providerId, 'credential')))
      .run()
    const shared = await instance.workspace(makerHeaders)

    const refused = shared.storageMigration.withAssetsLocked(
      async () => await instance.appleAccountChanged({ type: 'account-deleted', sub: '001234.apple' }),
    )

    await expect(refused).rejects.toMatchObject({ status: 423 })
    expect(await appleLink()).toEqual({ refreshToken: null, accessToken: null })
    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: maker.id }))

    await instance.appleAccountChanged({ type: 'account-deleted', sub: '001234.apple' })

    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.id }))
    expect(revocations).toEqual([])
  })

  it('keeps the Apple link for Apple’s next notice while a store copy for one of the account’s prints runs', async () => {
    const { instance, makerHeaders, maker, appleLink } = await appleMember()
    await instance.repository.database
      .delete(accountTable)
      .where(and(eq(accountTable.userId, maker.id), eq(accountTable.providerId, 'credential')))
      .run()
    const { repository } = await instance.workspace(makerHeaders)
    const requestId = await repository.createRequest({
      name: 'Ordered',
      quantity: 1,
      ownerUserId: maker.id,
      sourceUrl: 'https://example.com',
    })
    await repository.beginOperation('copy', {
      kind: 'copyModel',
      requestId,
      sourceRequestId: 'dragon',
      sourcePath: 'models/dragon.stl',
      destinationPath: createAssetKey(requestId, 'dragon.stl'),
      fileName: 'dragon.stl',
    })
    const deleted = { type: 'account-deleted', sub: '001234.apple' } as const

    await expect(instance.appleAccountChanged(deleted)).rejects.toMatchObject({ status: 423 })
    expect(await appleLink()).toBeDefined()

    await repository.abandonOperation('copy')
    await instance.appleAccountChanged(deleted)

    expect(await instance.repository.listAccounts()).not.toContainEqual(expect.objectContaining({ id: maker.id }))
  })

  it('keeps the last super admin’s account when the Apple account that was its only way in is deleted', async () => {
    const { instance, adminHeaders } = await appleMember()
    const { identity: admin } = await instance.workspace(adminHeaders)
    const context = await instance.auth.$context
    await context.internalAdapter.createAccount({ userId: admin.id, providerId: 'apple', accountId: 'admin.apple' })
    await instance.repository.database
      .delete(accountTable)
      .where(and(eq(accountTable.userId, admin.id), eq(accountTable.providerId, 'credential')))
      .run()

    await instance.appleAccountChanged({ type: 'account-deleted', sub: 'admin.apple' })

    expect(admin.superAdmin).toBe(true)
    expect(await instance.repository.listAccounts()).toContainEqual(expect.objectContaining({ id: admin.id }))
  })

  it('ignores a notification for an Apple account nobody linked, and email forwarding changes', async () => {
    const { instance, makerHeaders, appleLink } = await appleMember()

    await instance.appleAccountChanged({ type: 'consent-revoked', sub: 'someone-else' })
    await instance.appleAccountChanged({ type: 'email-disabled', sub: '001234.apple' })

    expect(await instance.auth.api.getSession({ headers: makerHeaders })).not.toBeNull()
    expect(await appleLink()).toEqual({ refreshToken: expect.any(String), accessToken: expect.any(String) })
  })
})

describe('distributed cutover upload ownership', () => {
  it('blocks uploads created by a rolled-back local release', async () => {
    const { localActiveUploads } = await import('./app')
    const datastore = { getUpload: vi.fn().mockRejectedValue({ name: 'NoSuchKey' }) }

    expect(await localActiveUploads(new Set(['local-upload']), true, datastore as never)).toBe(true)
  })

  it('allows uploads already stored in shared S3', async () => {
    const { localActiveUploads } = await import('./app')
    const datastore = { getUpload: vi.fn().mockResolvedValue({ id: 'shared-upload' }) }

    expect(await localActiveUploads(new Set(['shared-upload']), true, datastore as never)).toBe(false)
  })
})

function sessionCookies(headers: Headers) {
  const cookies = new Map(headers.getSetCookie().map((cookie) => cookie.split(';')[0].split(/=(.*)/s).slice(0, 2) as [string, string]))
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
}
