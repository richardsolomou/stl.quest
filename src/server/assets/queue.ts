import fs from 'node:fs'
import { AsyncResource } from 'node:async_hooks'
import { setImmediate } from 'node:timers/promises'
import { type ResourceLimits, Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import PQueue from 'p-queue'
import { errorMessage } from '../../core/error'
import type {
  AssetGenerationFailureKind,
  AssetGenerationOutcome,
  AssetGenerationStage,
  AssetStore,
  EventBus,
  PrintRequest,
  Repository,
  Telemetry,
} from '../../core/types'
import { MeshDemandRefused } from '../../core/mesh/demand'
import { InvalidMeshError, MeshTooLargeError } from '../../core/mesh/stl'
import { readSlicedFile, SlicedFileError, type SlicedPlate } from '../../core/slicedPlate'
import { isTessellatedFormat, meshKey, modelFormat, thumbnailKey } from '../../core/assetKeys'
import { requestKeepsAsset } from '../../core/request'
import {
  ASSET_GENERATION_MEMORY_BUDGET,
  ASSET_GENERATION_MEMORY_MULTIPLIER,
  assetGenerationCoverage,
  assetGenerationMemoryMultiplier,
  assetGenerationReservation,
  plateBuildReservation,
  TESSELLATION_MESH_HEAP_MB,
} from '../../core/uploadLimits'
import { generateVisualAssets, type GeneratedAssets, type VisualAssetWants } from './pipeline'
import { type PlateFootprint, type PlateObject, writePlateObject } from './plateObject'
import { logger } from '../logger'
import { withServerSpan } from '../optionalTelemetry'
import { acquireWorkLease, type WorkLocker, WorkLeaseLost } from '../workLock'
import { isRetryableStorageError } from '../../adapters/retryableError'
import { isAssetMissing } from '../../adapters/missingFile'
import { StorageQuotaExceededError } from '../managedStorage'

type WorkerConfig = { path: string; execArgv?: string[]; timeoutMs?: number }
type BuiltPlateObject = ReturnType<typeof writePlateObject>
type SourceMemory = { filePath: string; bytes: number; reservation: number }
type AssetQueueOptions = {
  concurrency?: number
  workerConfig?: WorkerConfig
  sourceByteBudget?: number
  workLocker?: WorkLocker
  currentStorage?: () => Promise<boolean>
  /** How many bytes the storage allowance still has room for; without it, storage has no allowance. */
  storageRoom?: () => Promise<number>
  retryDelayMs?: { initial: number; max: number }
  maxRetries?: number
  /**
   * How long a quote or a request form's upload waits for room in the memory budget, and then for the process's STEP
   * slot, before it fails as busy. Each wait has its own limit, so reading the file between them counts against neither.
   * A plate build's model and a sliced file wait as long for room in the budget.
   */
  measureWaitMs?: number
}

export function resolveAssetQueueLimits(environment: NodeJS.ProcessEnv = process.env) {
  return {
    concurrency: positiveInteger(environment.ASSET_WORKER_CONCURRENCY, 8, 'ASSET_WORKER_CONCURRENCY'),
    sourceByteBudget: positiveInteger(environment.ASSET_WORKER_MEMORY_MB, 4096, 'ASSET_WORKER_MEMORY_MB') * 1024 * 1024,
  }
}

function positiveInteger(value: string | undefined, fallback: number, name: string) {
  if (!value?.trim()) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${name} must be a positive integer`)
  return parsed
}

/**
 * How far past its reservation a mesh pass may be seen before it warns. A pass also holds its thumbnail's raster and
 * garbage its heap has yet to collect, measured up to about 15 MiB, which a small mesh's reservation does not count.
 */
export const MESH_MEMORY_WARNING_SLACK_BYTES = 32 * 1024 * 1024

/**
 * The heap a sliced file's worker may grow to, and what it reserves of the memory budget: the parser streams its
 * G-code, so this holds the largest inflated chunk and its lines whatever the file's size.
 */
export const SLICED_WORKER_HEAP_MB = 256

class ByteBudget {
  private used = 0
  private waiters: { bytes: number; resolve: (release: () => void) => void }[] = []
  readonly limit: number

  constructor(limit: number) {
    this.limit = Math.max(1, limit)
  }

  /**
   * Waits for room for `bytes`, in the order callers came. A `signal` that aborts first takes the waiter out of line,
   * so the smaller ones it held back can start, and rejects with its reason.
   */
  acquire(bytes: number, signal?: AbortSignal): Promise<() => void> {
    const reserved = Math.min(Math.max(bytes, 1), this.limit)
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const leave = () => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        this.drain()
        reject(signal!.reason)
      }
      const waiter = {
        bytes: reserved,
        resolve: (release: () => void) => {
          signal?.removeEventListener('abort', leave)
          resolve(release)
        },
      }
      signal?.addEventListener('abort', leave, { once: true })
      this.waiters.push(waiter)
      this.drain()
    })
  }

  private drain() {
    while (this.waiters[0] && this.used + this.waiters[0].bytes <= this.limit) {
      const waiter = this.waiters.shift()!
      this.used += waiter.bytes
      waiter.resolve(() => {
        this.used -= waiter.bytes
        this.drain()
      })
    }
  }
}

/**
 * The process's one STEP conversion. Every workspace runtime has its own queue and budget, but they share one process, and
 * a STEP conversion can grow the tessellator's heap toward its ceiling whatever the file's size. The workspace runtime
 * served longest ago goes next, so one workspace's backlog never holds another's conversion behind all of it, and
 * waiters from the same runtime go in the order they came.
 */
class TessellationSlot {
  private busy = false
  private turns = 0
  private lastTurn = new WeakMap<object, number>()
  private waiters: { workspace: object; resolve: (release: () => void) => void }[] = []

  /** Waits for the slot. A `signal` that aborts first takes the waiter out of line and rejects with its reason. */
  acquire(workspace: object, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const leave = () => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        reject(signal!.reason)
      }
      const waiter = {
        workspace,
        resolve: (release: () => void) => {
          signal?.removeEventListener('abort', leave)
          resolve(release)
        },
      }
      signal?.addEventListener('abort', leave, { once: true })
      this.waiters.push(waiter)
      this.drain()
    })
  }

  private drain() {
    if (this.busy || this.waiters.length === 0) return
    let next = 0
    for (let index = 1; index < this.waiters.length; index++) {
      if (this.goesBefore(this.waiters[index], this.waiters[next])) next = index
    }
    const [waiter] = this.waiters.splice(next, 1)
    this.busy = true
    this.lastTurn.set(waiter.workspace, ++this.turns)
    waiter.resolve(() => {
      this.busy = false
      this.drain()
    })
  }

  private goesBefore(a: { workspace: object }, b: { workspace: object }) {
    return (this.lastTurn.get(a.workspace) ?? 0) < (this.lastTurn.get(b.workspace) ?? 0)
  }
}

const tessellations = new TessellationSlot()

/**
 * Binds queued work to the async context that queued it. A full PQueue starts its next job from the one that just ended,
 * so without this a print's pass would run, and log, in the request context of the print before it.
 */
const queuedFrom = <T>(work: () => Promise<T>) => AsyncResource.bind(work)

function resolveWorkerConfig(): WorkerConfig | undefined {
  if (process.env.VITEST) return undefined
  if (import.meta.env?.DEV) {
    return { path: fileURLToPath(new URL('./worker.ts', import.meta.url)), execArgv: ['--import', 'tsx'] }
  }
  if (!import.meta.env?.PROD) return undefined
  for (const candidate of ['../assets-worker.mjs', './assets-worker.mjs', '../../assets-worker.mjs']) {
    try {
      const resolved = fileURLToPath(new URL(candidate, import.meta.url))
      if (fs.existsSync(resolved)) return { path: resolved }
    } catch {}
  }
  logger.warn({ event: 'asset_worker_unavailable' }, 'assets worker not found next to server bundle; generating assets in-process')
  return undefined
}

export class AssetGenerationQueue {
  private queue: PQueue
  // STEP models wait in a lane of their own, so a backlog waiting for the process's STEP slot holds no place that the
  // workspace's other models need. Each STEP pass reserves at least TESSELLATION_HEAP_BYTES while it waits, so the lane
  // runs one at a time and a STEP backlog can't take the whole source budget either.
  private stepQueue: PQueue
  private queued = new Set<string>()
  // Prints queued again while their pass ran, such as by a model replaced mid-pass, which run again once it ends.
  private queuedAgain = new Set<string>()
  private workerConfig = resolveWorkerConfig()
  private updateTimer: ReturnType<typeof setTimeout> | undefined
  private updateDone: Promise<void> | undefined
  private resolveUpdate: (() => void) | undefined
  private preflight: PQueue
  // With a work locker, scheduling holds its preflight place until the pass ends, so STEP models schedule in a line of
  // their own, one at a time, and their wait for the slot fills no place that other models need.
  private stepPreflight = new PQueue({ concurrency: 1 })
  private sourceBytes: ByteBudget
  private initialized: Promise<void>
  private workLocker?: WorkLocker
  private currentStorage: () => Promise<boolean>
  private storageRoom?: () => Promise<number>
  private backfillDone?: Promise<void>
  private stopping = false
  private retryDelayMs: { initial: number; max: number }
  private maxRetries: number
  private retryAttempts = new Map<string, number>()
  /** Prints whose running pass failed or is to be retried, read once the pass ends. */
  private readonly failedPasses = new Set<string>()
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private measureWaitMs: number

  constructor(
    private repository: Repository,
    private assets: AssetStore,
    private events: EventBus,
    private telemetry: Telemetry,
    options: AssetQueueOptions = {},
  ) {
    const {
      concurrency = 8,
      workerConfig = resolveWorkerConfig(),
      sourceByteBudget = ASSET_GENERATION_MEMORY_BUDGET,
      workLocker,
      currentStorage = async () => true,
      storageRoom,
      retryDelayMs = { initial: 5_000, max: 5 * 60_000 },
      maxRetries = 8,
      measureWaitMs = 30_000,
    } = options
    this.queue = new PQueue({ concurrency })
    this.stepQueue = new PQueue({ concurrency: 1 })
    this.measureWaitMs = measureWaitMs
    this.preflight = new PQueue({ concurrency })
    this.workerConfig = workerConfig
    this.sourceBytes = new ByteBudget(sourceByteBudget)
    this.workLocker = workLocker
    this.currentStorage = currentStorage
    this.storageRoom = storageRoom
    this.retryDelayMs = retryDelayMs
    this.maxRetries = maxRetries
    this.initialized = this.repository.requeueInterruptedAssetGeneration()
  }

  async enqueue(requestId: string) {
    await this.initialized
    await this.repository.queueAssetGeneration(requestId)
    this.add(requestId)
  }

  private add(requestId: string) {
    if (this.queued.has(requestId)) {
      this.queuedAgain.add(requestId)
      return
    }
    this.queued.add(requestId)
    void this.preflight.add(queuedFrom(() => this.route(requestId))).catch((error) => this.scheduleFailed(requestId, error))
  }

  /** Sends a STEP model to its own scheduling line and lane by the file's name, and schedules any other model here. */
  private async route(requestId: string) {
    const request = await this.repository.getRequest(requestId)
    if (request?.filePath && isTessellatedFormat(modelFormat(request.filePath))) {
      void this.stepPreflight
        .add(queuedFrom(() => this.schedule(requestId, this.stepQueue)))
        .catch((error) => this.scheduleFailed(requestId, error))
      return
    }
    await this.schedule(requestId, this.queue)
  }

  private scheduleFailed(requestId: string, error: unknown) {
    this.queued.delete(requestId)
    this.queuedAgain.delete(requestId)
    logger.error({ err: error, event: 'asset_generation_queue_failed', request_id: requestId }, 'visual asset queue job failed')
  }

  /** Frees a print's slot once its pass ends, and queues it again when something asked for that while the pass ran. */
  private settle(requestId: string) {
    this.queued.delete(requestId)
    if (this.queuedAgain.delete(requestId)) this.add(requestId)
  }

  async backfill() {
    await this.initialized
    this.backfillDone ??= this.feedBackfill().finally(() => (this.backfillDone = undefined))
  }

  /**
   * Queues again every print that still waits for its assets. A pass that skips a print while storage changes, or
   * that loses its lease, leaves the print pending for a later pass, and without this it waits for the next restart.
   * Storage failures stay with `recoverStorageFailures`, which first checks that storage is healthy.
   */
  async resumePending() {
    await this.initialized
    if (this.stopping) return
    this.backfillDone ??= this.feedCandidates().finally(() => (this.backfillDone = undefined))
  }

  async idle() {
    await this.initialized
    await this.backfillDone
    await this.preflight.onIdle()
    await this.stepPreflight.onIdle()
    await Promise.all([this.queue.onIdle(), this.stepQueue.onIdle()])
    await this.updateDone
  }

  async shutdown() {
    this.stopping = true
    for (const timer of this.retryTimers.values()) clearTimeout(timer)
    this.retryTimers.clear()
    this.preflight.pause()
    this.stepPreflight.pause()
    await Promise.all([this.preflight.onPendingZero(), this.stepPreflight.onPendingZero()])
    await Promise.all([this.queue.onIdle(), this.stepQueue.onIdle()])
    this.queue.pause()
    this.stepQueue.pause()
    await this.updateDone
  }

  /**
   * Requeues up to `limit` prints whose stages failed on storage, once a probe shows storage is
   * healthy again, so an outage that outlasts the retries heals without a restart. Each recovered
   * print gets a fresh, still bounded retry budget. A file that a full allowance refused waits
   * until it fits, since a pass before then would only be refused again.
   */
  async recoverStorageFailures(limit: number) {
    await this.initialized
    if (this.stopping || !(await this.currentStorage())) return
    const prints = await this.repository.storageFailedAssetGeneration(limit, await this.storageRoom?.())
    if (!prints.length) return
    await this.assets.writable()
    if (this.stopping) return
    await this.repository.requeueStorageFailedAssetGeneration(prints)
    for (const { requestId } of prints) this.add(requestId)
  }

  // Backfill runs whenever the workspace runtime starts, so each start retries storage failures with a fresh budget, except
  // those that wait for room in the storage allowance, which stay with `recoverStorageFailures`.
  private async feedBackfill() {
    await this.repository.requeueStorageFailedAssetGeneration()
    await this.feedCandidates()
  }

  private async feedCandidates() {
    let afterId: string | undefined
    while (!this.stopping) {
      const requestIds = await this.repository.assetGenerationCandidates(afterId, 100)
      if (!requestIds.length) return
      // A print waiting out its retry delay is queued again by that retry.
      for (const requestId of requestIds) if (!this.retryTimers.has(requestId)) this.add(requestId)
      afterId = requestIds.at(-1)
      await Promise.all([this.preflight, this.stepPreflight, this.queue, this.stepQueue].map((queue) => queue.onSizeLessThan(100)))
    }
  }

  stats() {
    const pending = this.queue.pending + this.stepQueue.pending
    const queued = Math.max(0, this.queued.size - pending)
    return {
      queued,
      pending,
      concurrency: this.queue.concurrency,
      worker: !!this.workerConfig,
      visual: { queued, running: pending, concurrency: this.queue.concurrency },
    }
  }

  private async schedule(requestId: string, lane: PQueue) {
    if (!this.workLocker) {
      // A pass in the worker queue frees the print's slot when it ends, so a pass that starts no work frees it here.
      if (!(await this.scheduleClaimed(requestId, lane))) this.settle(requestId)
      return
    }
    const lease = await acquireWorkLease(this.workLocker, `assets:${requestId}`, false)
    if (!lease) {
      this.settle(requestId)
      return
    }
    try {
      await this.scheduleClaimed(requestId, lane, lease.signal)
    } finally {
      await lease.release()
      this.settle(requestId)
    }
  }

  private async scheduleClaimed(requestId: string, lane: PQueue, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (!(await this.currentStorage())) return false
    const request = await this.repository.getRequest(requestId)
    if (!request?.filePath) return false
    const memory = await this.sourceMemory(requestId, request.filePath)
    const priority = memory ? -memory.reservation : Number.MIN_SAFE_INTEGER
    // The file's name picked the lane in `route`. A model replaced by a STEP file since still takes the slot, from the
    // other lane.
    if (!this.workLocker) {
      void lane
        .add(
          queuedFrom(() => this.processWithinBudget(requestId, memory)),
          { priority },
        )
        .catch((error) =>
          logger.error({ err: error, event: 'asset_generation_queue_failed', request_id: requestId }, 'visual asset queue job failed'),
        )
        .finally(() => this.settle(requestId))
      return true
    }
    await lane.add(
      queuedFrom(() => this.processWithinBudget(requestId, memory, signal)),
      { priority },
    )
    return true
  }

  private async sourceMemory(requestId: string, filePath: string): Promise<SourceMemory | undefined> {
    const size = await this.assets.stat(filePath).catch((error) => {
      logger.warn(
        { err: error, event: 'asset_source_size_lookup_failed', request_id: requestId },
        'asset source size lookup failed; reserving the full generation budget',
      )
      return undefined
    })
    return (
      size && {
        filePath,
        bytes: size.size,
        reservation: assetGenerationReservation(filePath, size.size),
      }
    )
  }

  /** The largest model of this file's format that the memory budget can convert. */
  private sourceLimit(filePath: string) {
    return Math.max(1, Math.floor(this.sourceBytes.limit / assetGenerationMemoryMultiplier(filePath)))
  }

  /**
   * Generating a print's assets reserves its model's share of the memory budget (see `assetGenerationReservation`).
   * An owner can replace the model at any time, under another name or the same one, so a pass reads no more of it than
   * its reservation covers, and a model that has outgrown the reservation sends the job back to measure and reserve again.
   * So does a mesh whose parse tells it holds more than its size reserved, with what it holds.
   */
  private async processWithinBudget(requestId: string, memory: SourceMemory | undefined, signal?: AbortSignal) {
    let reserved = memory
    for (;;) {
      signal?.throwIfAborted()
      if (!(await this.repository.getRequest(requestId))) return
      const limit = reserved && this.sourceLimit(reserved.filePath)
      if (reserved && limit !== undefined && reserved.bytes > limit) {
        await this.failOversizedGeneration(requestId, reserved.bytes, limit)
        return
      }
      const held = Math.min(reserved ? reserved.reservation : Number.POSITIVE_INFINITY, this.sourceBytes.limit)
      const release = await this.sourceBytes.acquire(held)
      let outcome: 'outgrown' | number | undefined
      try {
        const request = await this.repository.getRequest(requestId)
        if (!request?.filePath) return
        const { filePath } = request
        outcome = await withServerSpan('assets.generate', () => this.process(request, filePath, held, signal), {
          attributes: { model_format: modelFormat(filePath) ?? 'unknown' },
          // A pass records its own failure rather than throwing it.
          result: () => (this.failedPasses.has(requestId) ? { outcome: 'error' } : { outcome: 'success', expected: true }),
        })
        if (outcome === undefined) return
      } finally {
        release()
        this.failedPasses.delete(requestId)
      }
      const request = await this.repository.getRequest(requestId)
      if (!request?.filePath) return
      const measured = await this.sourceMemory(requestId, request.filePath)
      if (typeof outcome === 'number') {
        // The pass stopped before it held more than it reserved, and the model is the same size or bigger, so it holds at
        // least as much again.
        reserved = measured && { ...measured, reservation: Math.max(outcome, measured.reservation) }
        continue
      }
      // A size lookup that disagrees with what storage serves would send the job round forever, so it takes the whole budget.
      reserved = measured && reserved && measured.reservation > reserved.reservation ? measured : undefined
    }
  }

  /**
   * One asset pass of a request's model, within `held` bytes of the budget. It ends `'outgrown'` when the file is larger
   * than `held` covers, and with the bytes the pass needs when its parse tells it would hold more, so the job reserves
   * again. Either way its stages go back to pending.
   */
  private async process(
    request: PrintRequest,
    filePath: string,
    held: number,
    signal?: AbortSignal,
  ): Promise<'outgrown' | number | undefined> {
    const requestId = request.id
    const startedAt = performance.now()
    const log = logger.child({ request_id: requestId })
    const printType = request.printerId
      ? (await this.repository.listInventory('printers')).find((printer) => printer.id === request.printerId)?.printType
      : request.requestedPrintType
    const jobs = await this.repository.assetGenerationJobs(requestId)
    const wants = {
      geometry: jobs.some((job) => job.stage === 'geometry' && job.status === 'pending'),
      thumbnail: jobs.some((job) => job.stage === 'thumbnail' && job.status === 'pending'),
      preview: jobs.some((job) => job.stage === 'preview' && job.status === 'pending'),
    }
    const needsGeometry = wants.geometry
    if (!wants.thumbnail && !wants.preview && !needsGeometry) return
    if (!(await this.currentStorage())) return
    const stages = [
      wants.geometry ? 'geometry' : undefined,
      wants.thumbnail ? 'thumbnail' : undefined,
      wants.preview ? 'preview' : undefined,
    ].filter(Boolean) as AssetGenerationStage[]
    await this.repository.startAssetGeneration(requestId, stages)
    // An upload that lands after the pass read the request sends its stages back to pending, and this claims them. A model
    // of another format with the same name shares the old one's mesh key, so the pass gives them back and queues the
    // print again, to run for the new model once this pass ends.
    if ((await this.repository.getRequest(requestId))?.filePath !== filePath) {
      await this.repository.requeueAssetGeneration(requestId, stages)
      this.add(requestId)
      return
    }
    if (!(await this.currentStorage())) {
      await this.repository.requeueAssetGeneration(requestId, stages)
      return
    }
    log.info({ event: 'asset_generation_started', ...wants, needs_geometry: needsGeometry }, 'visual asset generation started')
    this.publishUpdate()

    let file: Uint8Array
    const limit = this.sourceLimit(filePath)
    // A pass that holds the whole budget, because its reservation is larger or unknown, can hold no more, so it reads
    // up to the size limit.
    const covered = held >= this.sourceBytes.limit ? limit : Math.min(limit, assetGenerationCoverage(filePath, held))
    try {
      file = await readAll(await this.assets.read(filePath), covered)
    } catch (error) {
      if (error instanceof SourceTooLargeError && covered < limit) {
        await this.repository.requeueAssetGeneration(requestId, stages)
        return 'outgrown'
      }
      log.warn({ err: error, event: 'asset_source_read_failed' }, 'asset source read failed')
      if (!(await this.retry(requestId, stages, error))) {
        if (!(error instanceof SourceTooLargeError)) this.telemetry.exception(error, { action: 'assets_read', print_type: printType })
        // Only a missing or oversized source is the print's own fault; other storage faults heal once storage is healthy again.
        await this.fail(
          requestId,
          stages,
          error,
          error instanceof SourceTooLargeError ? 'too_large' : isAssetMissing(error) ? 'permanent' : 'storage',
        )
      }
      this.publishUpdate()
      return
    }

    await setImmediate()
    try {
      signal?.throwIfAborted()
      const visual = { thumbnail: wants.thumbnail, preview: wants.preview, tessellate: isTessellatedFormat(modelFormat(filePath)) }
      const generated = await this.runPipeline(file, visual, { signal, reservedBytes: held }, async (thumbnailPng) => {
        signal?.throwIfAborted()
        const thumbnailPath = thumbnailKey(filePath, 'image/png')
        const written = await this.writeStage(requestId, 'thumbnail', thumbnailPath, thumbnailPng, log)
        signal?.throwIfAborted()
        if (written) await this.finishWritten(requestId, 'thumbnail', { status: 'ready', path: thumbnailPath }, filePath, log)
        this.publishUpdate()
      })
      signal?.throwIfAborted()
      logAssetMemory(log, generated, held)
      await this.repository.setModelDimensions(
        requestId,
        generated.modelDimensions,
        generated.modelVolumeMm3,
        generated.modelSurfaceAreaMm2,
        stages,
        filePath,
      )
      if (wants.geometry) {
        const meshPath = generated.meshStl ? meshKey(filePath) : undefined
        signal?.throwIfAborted()
        const written = !meshPath || (await this.writeStage(requestId, 'geometry', meshPath, generated.meshStl!, log))
        signal?.throwIfAborted()
        if (written)
          await this.finishWritten(
            requestId,
            'geometry',
            generated.modelVolumeMm3 === undefined
              ? { status: 'skipped', path: meshPath, error: 'Model volume could not be calculated from this mesh.' }
              : { status: 'ready', path: meshPath },
            filePath,
            log,
          )
      }
      if (wants.preview) {
        if (generated.previewStl) {
          const previewPath = this.assets.previewPath(filePath)
          signal?.throwIfAborted()
          const written = await this.writeStage(requestId, 'preview', previewPath, generated.previewStl, log)
          signal?.throwIfAborted()
          if (written) await this.finishWritten(requestId, 'preview', { status: 'ready', path: previewPath }, filePath, log)
        } else {
          await this.repository.finishAssetGeneration(requestId, 'preview', { status: 'skipped' }, filePath)
        }
      }
      this.retryAttempts.delete(requestId)
      this.publishUpdate()
      log.info(
        {
          event: 'asset_generation_completed',
          // Only a refused write gets a pass this far without all it wanted.
          outcome: this.failedPasses.has(requestId) ? 'storage_refused' : 'success',
          duration_ms: Math.round(performance.now() - startedAt),
          slot_wait_ms: generated.slotWaitMs,
          ...wants,
          needs_geometry: needsGeometry,
        },
        'visual asset generation completed',
      )
    } catch (error) {
      const current = await this.repository.assetGenerationJobs(requestId)
      const running = (['geometry', 'thumbnail', 'preview'] as const).filter((stage) =>
        current.some((job) => job.stage === stage && job.status === 'running'),
      )
      if (error instanceof WorkLeaseLost) {
        // Losing the lease says nothing about the print, so never record it as failed.
        if (!(await this.retry(requestId, running, error))) await this.repository.requeueAssetGeneration(requestId, running)
      } else if (error instanceof AssetWriteError) {
        log.warn({ err: error.cause, event: 'asset_write_failed' }, 'generated asset write failed')
        if (!(await this.retry(requestId, running, error.cause))) {
          this.telemetry.exception(error.cause, { action: 'assets_write', print_type: printType })
          await this.fail(requestId, running, error.cause, 'storage')
        }
      } else if (error instanceof MeshDemandRefused && error.withoutPreview <= this.sourceBytes.limit) {
        // A preview that alone takes the pass over the whole budget fails, and the rest runs again without it.
        const previewFits = error.bytes <= this.sourceBytes.limit
        if (!previewFits) await this.fail(requestId, ['preview'], meshOverBudget(error, this.sourceBytes.limit, 'preview'), 'too_large')
        const needed = previewFits ? error.bytes : error.withoutPreview
        log.info(
          {
            event: 'asset_mesh_memory_reserving_again',
            triangles: error.triangles,
            reserved_bytes: held,
            needed_bytes: needed,
            preview_over_budget: !previewFits,
          },
          'mesh asset pass reserving again for what its triangles hold',
        )
        await this.repository.requeueAssetGeneration(
          requestId,
          running.filter((stage) => previewFits || stage !== 'preview'),
        )
        this.publishUpdate()
        return needed
      } else if (error instanceof MeshTooLargeError || error instanceof MeshDemandRefused) {
        const tooLarge = error instanceof MeshDemandRefused ? meshOverBudget(error, this.sourceBytes.limit) : error
        log.warn(
          { err: tooLarge, event: 'asset_generation_mesh_too_large', model_format: modelFormat(filePath) },
          'model too complex to process',
        )
        await this.fail(requestId, running, tooLarge, 'too_large')
      } else if (error instanceof InvalidMeshError) {
        // Malformed or truncated mesh input is a bad upload, not a server fault: record a
        // controlled failure so retries stop, and do not report it to error tracking.
        log.warn({ err: error, event: 'asset_generation_invalid_mesh' }, 'visual asset generation skipped invalid mesh')
        await this.fail(requestId, running, error, 'permanent')
      } else {
        this.telemetry.exception(error, { action: 'assets_generate', print_type: printType })
        log.warn({ err: error, event: 'asset_generation_failed' }, 'visual asset generation failed')
        await this.fail(requestId, running, error, 'permanent')
      }
      this.publishUpdate()
    }
  }

  /**
   * Measures a model that belongs to no request yet, such as a visitor's upload to a public form, in the same worker,
   * deadline, and memory budget as a request's assets, without drawing a thumbnail or preview. `fileName` decides the
   * format, so a STEP file is tessellated and reserves what a request's STEP model does. The budget is reserved for
   * `size` before `read` loads the file, so uploads finishing together wait their turn rather than all sit in memory. The
   * worker takes the buffer.
   */
  async measureModel(
    fileName: string,
    size: number,
    read: () => Promise<Uint8Array>,
  ): Promise<Pick<GeneratedAssets, 'modelDimensions' | 'modelVolumeMm3' | 'modelSurfaceAreaMm2'>> {
    const limit = this.sourceLimit(fileName)
    if (size > limit) throw new SourceTooLargeError(limit, size)
    // A measurement makes no preview, so it reserves none of the preview's encoding.
    return await this.reservingAgain(assetGenerationReservation(fileName, size, false), (held) =>
      this.measureWithin(fileName, size, read, held),
    )
  }

  /**
   * Runs a pass that reads its file once it holds `held` bytes of the budget, starting with `reservation`. A pass refused
   * with `MeshDemandRefused` runs again, reading its file again, for what its triangles hold, or fails as too large when
   * that is more than the whole budget.
   */
  private async reservingAgain<T>(reservation: number, pass: (held: number) => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await pass(Math.min(reservation, this.sourceBytes.limit))
      } catch (error) {
        if (!(error instanceof MeshDemandRefused)) throw error
        if (error.bytes > this.sourceBytes.limit) throw meshOverBudget(error, this.sourceBytes.limit)
        reservation = error.bytes
      }
    }
  }

  /** One measurement pass within `held` bytes of the budget, which reads the file once it has them. */
  private async measureWithin(fileName: string, size: number, read: () => Promise<Uint8Array>, held: number) {
    // A visitor waits on this, so each of its waits, for memory and then for another workspace's conversion, is bounded.
    const release = await this.withinWait((signal) => this.sourceBytes.acquire(held, signal), {
      error: () => new AssetMemoryBusyError(),
      event: 'asset_measure_memory_busy',
      work: 'model measurement',
      reason: 'room in the memory budget',
    })
    try {
      const file = await read()
      if (file.byteLength > size) throw new SourceTooLargeError(size, file.byteLength)
      await setImmediate()
      return await this.withinWait(
        async (signal) => {
          const generated = await this.runPipeline(
            file,
            { thumbnail: false, preview: false, tessellate: isTessellatedFormat(modelFormat(fileName)) },
            { wait: signal, reservedBytes: held },
            () => undefined,
          )
          logAssetMemory(logger, generated, held)
          const { modelDimensions, modelVolumeMm3, modelSurfaceAreaMm2 } = generated
          return { modelDimensions, modelVolumeMm3, modelSurfaceAreaMm2 }
        },
        { error: () => new TessellationBusyError(), event: 'asset_measure_slot_busy', work: 'model measurement', reason: 'the STEP slot' },
      )
    } finally {
      release()
    }
  }

  /** Runs `work` with a signal that aborts with `busy`'s error once it has waited `measureWaitMs`, and logs that. */
  private async withinWait<T>(
    work: (signal: AbortSignal) => Promise<T>,
    busy: { error: () => Error; event: string; work: string; reason: string },
  ) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(busy.error()), this.measureWaitMs)
    try {
      return await work(controller.signal)
    } catch (error) {
      if (controller.signal.aborted && error === controller.signal.reason)
        logger.warn({ event: busy.event, wait_ms: this.measureWaitMs }, `${busy.work} waited too long for ${busy.reason}`)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Converts the model at `path` and appends it to a plate's model XML, off the request thread and within the same
   * deadline and memory budget as visual assets, so a plate build can't stall or exhaust the server. It reserves what
   * its model can hold (see `plateBuildReservation`), and a build whose parse or mesh tells it holds more runs again for
   * that, as a measurement does, having written nothing. A slicer waits on the build, so each wait for room in the budget
   * is bounded and fails as `AssetMemoryBusyError`, before the read.
   */
  async writePlateObject(path: string, object: PlateObject, xmlPath: string): Promise<PlateFootprint> {
    const limit = this.sourceLimit(path)
    const size = (await this.assets.stat(path))?.size ?? limit
    if (size > limit) throw new SourceTooLargeError(limit, size)
    return await this.reservingAgain(plateBuildReservation(path, size), (held) => this.plateWithin(path, limit, object, xmlPath, held))
  }

  /** One plate build of the model at `path` within `held` bytes of the budget, which reads the model once it has them. */
  private async plateWithin(path: string, limit: number, object: PlateObject, xmlPath: string, held: number) {
    const release = await this.withinWait((signal) => this.sourceBytes.acquire(held, signal), {
      error: () => new AssetMemoryBusyError(),
      event: 'asset_plate_memory_busy',
      work: 'plate build',
      reason: 'room in the memory budget',
    })
    try {
      const file = await readAll(await this.assets.read(path), limit)
      await setImmediate()
      const budget = { reserved: held, limit: this.sourceBytes.limit }
      let built: BuiltPlateObject | undefined
      if (!this.workerConfig) built = writePlateObject(file, object, xmlPath, budget)
      else
        await this.inWorker({ mode: 'plate', file, object, xmlPath, budget }, file, (reply: { stage: 'complete' } & BuiltPlateObject) => {
          built = reply
        })
      if (!built) throw new Error('asset worker exited without a footprint')
      logAssetMemory(logger.child({ work: 'plate build' }), built, held)
      return { width: built.width, depth: built.depth }
    } finally {
      release()
    }
  }

  /**
   * Reads a sliced file off the request thread, within the same deadline as visual assets and a capped heap reserved
   * from their memory budget, so a file that inflates or amplifies without end can't stall or exhaust the server. Any
   * way its worker fails, it is logged and thrown as a `SlicedFileError`, so the file is refused rather than retried.
   * Its wait for room in the budget is bounded instead, and fails as `AssetMemoryBusyError` for the sender to retry.
   */
  async readSlicedFile(file: Uint8Array, stoppedAt?: number): Promise<SlicedPlate[]> {
    // The worker takes the file's buffer, so its size is read first.
    const bytes = file.byteLength
    const heapMb = Math.max(SLICED_WORKER_HEAP_MB, Math.ceil((bytes * ASSET_GENERATION_MEMORY_MULTIPLIER) / (1 << 20)))
    // Outside the `try`, so a wait that runs out stays busy rather than becoming an unreadable file.
    const release = await this.withinWait((signal) => this.sourceBytes.acquire(heapMb << 20, signal), {
      error: () => new AssetMemoryBusyError(),
      event: 'asset_sliced_memory_busy',
      work: 'sliced file read',
      reason: 'room in the memory budget',
    })
    try {
      await setImmediate()
      if (!this.workerConfig) return readSlicedFile(file, 'print.gcode.3mf', stoppedAt)
      let plates: SlicedPlate[] | undefined
      await this.inWorker(
        { mode: 'sliced', file, stoppedAt },
        file,
        (reply: { stage: 'complete'; plates: SlicedPlate[] }) => {
          plates = reply.plates
        },
        { maxOldGenerationSizeMb: heapMb },
      )
      if (!plates) throw new Error('asset worker exited without plates')
      return plates
    } catch (error) {
      const unreadable =
        error instanceof SlicedFileError ? error : new SlicedFileError(errorMessage(error, String(error)), { cause: error })
      logger.warn({ event: 'sliced_file_unreadable', reason: unreadable.message, bytes }, 'sliced file unreadable')
      throw unreadable
    } finally {
      release()
    }
  }

  /**
   * Runs the visual pipeline, holding the process's one STEP slot while it tessellates. `wants.tessellate` comes from the
   * file the caller read, so a model replaced by a STEP file while its job waited for budget still takes the slot. A job
   * waiting here keeps its budget reservation. `wait` aborting stops the wait, and so does `signal`, a job's work lease,
   * which is checked again once the slot is granted, so a job that lost its lease while it waited converts nothing.
   * `slotWaitMs` is how long the job waited. The slot covers the conversion, not saving its thumbnail: a save that stalls
   * on storage would otherwise hold every workspace's STEP models with no deadline, so the save starts without the
   * pipeline waiting on it, and the run waits for it once the slot is free.
   */
  private async runPipeline(
    file: Uint8Array,
    wants: VisualAssetWants,
    { wait, signal, reservedBytes }: { wait?: AbortSignal; signal?: AbortSignal; reservedBytes: number },
    thumbnailReady: (thumbnail: Uint8Array) => void | Promise<void>,
  ): Promise<GeneratedAssets & { slotWaitMs?: number }> {
    if (!wants.tessellate) return await this.generate(file, wants, reservedBytes, thumbnailReady)
    const waitStarted = performance.now()
    const release = await tessellations.acquire(this, wait && signal ? AbortSignal.any([wait, signal]) : (wait ?? signal))
    const slotWaitMs = Math.round(performance.now() - waitStarted)
    if (signal?.aborted) {
      release()
      signal.throwIfAborted()
    }
    const saves: Promise<void>[] = []
    const startSave = (thumbnail: Uint8Array) => {
      const save = (async () => await thumbnailReady(thumbnail))()
      save.catch(() => undefined)
      saves.push(save)
    }
    let generated: GeneratedAssets
    try {
      generated = await this.generate(file, wants, reservedBytes, startSave)
    } catch (error) {
      release()
      await Promise.allSettled(saves)
      throw error
    }
    release()
    await Promise.all(saves)
    return { ...generated, slotWaitMs }
  }

  private async generate(
    file: Uint8Array,
    wants: VisualAssetWants,
    reservedBytes: number,
    thumbnailReady: (thumbnail: Uint8Array) => void | Promise<void>,
  ): Promise<GeneratedAssets> {
    const budget = { reserved: reservedBytes, limit: this.sourceBytes.limit }
    if (!this.workerConfig) return generateVisualAssets(file, wants, thumbnailReady, budget)
    let result: GeneratedAssets | undefined
    await this.inWorker(
      { mode: 'visual', file, wants, budget },
      file,
      async (reply: { stage: 'thumbnail'; thumbnailPng: Uint8Array } | ({ stage: 'complete' } & GeneratedAssets)) => {
        if (reply.stage === 'thumbnail') await thumbnailReady(reply.thumbnailPng)
        else result = reply
      },
      // The tessellator returns its mesh as JavaScript arrays, so this heap bounds the mesh to what the pass reserved.
      wants.tessellate ? { maxOldGenerationSizeMb: TESSELLATION_MESH_HEAP_MB } : undefined,
    )
    if (!result) throw new Error('asset worker exited without a result')
    return result
  }

  /** Runs one job in a fresh worker, settling once it exits and every reply has been handled, or failing at the deadline. */
  private inWorker<Reply extends { stage: string }>(
    workerData: Record<string, unknown>,
    file: Uint8Array,
    onReply: (reply: Reply) => void | Promise<void>,
    resourceLimits?: ResourceLimits,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.workerConfig!.path, {
        workerData,
        transferList: [file.buffer as ArrayBuffer],
        execArgv: this.workerConfig!.execArgv,
        resourceLimits,
      })
      let failure: unknown
      let handled = Promise.resolve()
      // A CAD model that cannot be tessellated in time or memory is too complex for this server, which exporting it again
      // won't fix.
      const tessellating = (workerData as { wants?: VisualAssetWants }).wants?.tessellate
      const deadline = setTimeout(() => {
        failure ??= new (tessellating ? MeshTooLargeError : InvalidMeshError)('model processing exceeded the time limit')
        void worker.terminate()
      }, this.workerConfig!.timeoutMs ?? 120_000)
      worker.on(
        'message',
        (
          reply:
            | ({ ok: true } & Reply)
            | {
                ok: false
                message: string
                invalidMesh?: boolean
                meshTooLarge?: boolean
                slicedFile?: boolean
                demand?: { bytes: number; triangles: number; withoutPreview: number }
              },
        ) => {
          if (!reply.ok) {
            failure ??= reply.demand
              ? new MeshDemandRefused(reply.demand.bytes, reply.demand.triangles, reply.demand.withoutPreview)
              : reply.meshTooLarge
                ? new MeshTooLargeError(reply.message)
                : reply.invalidMesh
                  ? new InvalidMeshError(reply.message)
                  : reply.slicedFile
                    ? new SlicedFileError(reply.message)
                    : new Error(reply.message)
            return
          }
          handled = handled
            .then(() => onReply(reply))
            .catch((error: unknown) => {
              failure ??= error
            })
        },
      )
      worker.once('error', (error: Error & { code?: string }) => {
        failure ??=
          tessellating && error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new MeshTooLargeError('STEP model’s mesh needs more memory than a conversion may use', { cause: error })
            : error
      })
      worker.once('exit', (code) => {
        clearTimeout(deadline)
        void handled.then(() => {
          if (failure || code !== 0) reject(failure ?? new Error(`asset worker exited with code ${code}`))
          else resolve()
        })
      })
    })
  }

  // A requeued job is only picked up again by a backfill, which runs when the workspace runtime
  // starts, so a transient failure would otherwise leave the print pending until a restart.
  // Non-transient errors and exhausted retries return false so the caller records the failure.
  private async retry(requestId: string, stages: AssetGenerationStage[], error: unknown) {
    const attempt = (this.retryAttempts.get(requestId) ?? 0) + 1
    if (attempt > this.maxRetries || !(error instanceof WorkLeaseLost || isRetryableStorageError(error))) return false
    await this.repository.requeueAssetGeneration(requestId, stages)
    this.retryAttempts.set(requestId, attempt)
    this.failedPasses.add(requestId)
    this.retryLater(requestId, Math.min(this.retryDelayMs.max, this.retryDelayMs.initial * 2 ** (attempt - 1)))
    return true
  }

  /**
   * Writes a stage's file, and is false when a full storage allowance refused it. That fails the stage alone, so the pass
   * goes on to learn what each of its files needs, and `recoverStorageFailures` makes them once they fit.
   */
  private async writeStage(requestId: string, stage: AssetGenerationStage, path: string, bytes: Uint8Array, log: typeof logger) {
    try {
      await this.assets.write(path, bytes)
      return true
    } catch (error) {
      if (!(error instanceof StorageQuotaExceededError)) throw new AssetWriteError(error)
      log.warn({ event: 'asset_write_refused', stage, required_bytes: error.requiredBytes }, 'the storage allowance is full')
      this.failedPasses.add(requestId)
      const { message, requiredBytes } = error
      await this.repository.finishAssetGeneration(requestId, stage, {
        status: 'failed',
        error: message,
        failureKind: 'storage',
        requiredBytes,
      })
      return false
    }
  }

  /**
   * Records the outcome of a stage that wrote a file. Once the request holds another model the outcome goes unrecorded
   * and nothing names the file, so the pass removes it; it keeps a key the request's own model shares, which the pass
   * over that model writes again.
   */
  private async finishWritten(
    requestId: string,
    stage: AssetGenerationStage,
    outcome: AssetGenerationOutcome & { status: 'ready' | 'skipped' },
    filePath: string,
    log: typeof logger,
  ) {
    if (await this.repository.finishAssetGeneration(requestId, stage, outcome, filePath)) return
    if (!outcome.path || requestKeepsAsset(await this.repository.getRequest(requestId), outcome.path)) return
    try {
      await this.assets.remove(outcome.path)
    } catch (error) {
      log.warn({ err: error, event: 'asset_unrecorded_remove_failed', stage }, 'could not remove a generated asset nothing records')
    }
  }

  private async fail(requestId: string, stages: AssetGenerationStage[], error: unknown, failureKind: AssetGenerationFailureKind) {
    this.retryAttempts.delete(requestId)
    this.failedPasses.add(requestId)
    const outcome = { status: 'failed', error: errorMessage(error, String(error)), failureKind } as const
    for (const stage of stages) await this.repository.finishAssetGeneration(requestId, stage, outcome)
  }

  private retryLater(requestId: string, delay: number) {
    if (this.stopping) return
    clearTimeout(this.retryTimers.get(requestId))
    const timer = setTimeout(() => {
      this.retryTimers.delete(requestId)
      // The failed pass still holds the slot until its lease is released; adding now would be a no-op.
      if (this.queued.has(requestId)) this.retryLater(requestId, delay)
      else this.add(requestId)
    }, delay)
    timer.unref()
    this.retryTimers.set(requestId, timer)
  }

  private publishUpdate() {
    if (this.updateTimer) return
    this.updateDone = new Promise((resolve) => {
      this.resolveUpdate = resolve
    })
    this.updateTimer = setTimeout(() => {
      this.updateTimer = undefined
      this.events.publish('request.updated')
      this.resolveUpdate?.()
      this.resolveUpdate = undefined
      this.updateDone = undefined
    }, 150)
  }

  private async failOversizedGeneration(requestId: string, sourceBytes: number, maxSourceBytes: number) {
    const stages = (await this.repository.assetGenerationJobs(requestId)).filter((job) => job.status === 'pending').map((job) => job.stage)
    if (!stages.length) return
    const error = new SourceTooLargeError(maxSourceBytes, sourceBytes)
    await this.repository.startAssetGeneration(requestId, stages)
    for (const stage of stages)
      await this.repository.finishAssetGeneration(requestId, stage, { status: 'failed', error: error.message, failureKind: 'too_large' })
    this.publishUpdate()
    logger.warn(
      {
        event: 'asset_generation_source_too_large',
        request_id: requestId,
        source_bytes: sourceBytes,
        max_source_bytes: maxSourceBytes,
      },
      'asset source exceeds generation memory budget',
    )
  }
}

/**
 * Logs the most a pass was seen holding beside what it held of the budget, and warns when it held more, so a
 * reservation that falls short shows up: a STEP conversion's with its converter's heaps, a mesh's with its triangles.
 */
function logAssetMemory(
  log: Pick<typeof logger, 'info' | 'warn'>,
  { tessellation, meshMemory }: Pick<GeneratedAssets, 'tessellation' | 'meshMemory'>,
  reserved: number,
) {
  if (meshMemory) {
    // An unknown peak logs as null and never warns: a reading that cannot be right says nothing of the reservation.
    const { peakBytes = null } = meshMemory
    const fields = { triangles: meshMemory.triangles, peak_bytes: peakBytes, reserved_bytes: reserved }
    if (peakBytes !== null && peakBytes > reserved + MESH_MEMORY_WARNING_SLACK_BYTES)
      log.warn({ event: 'asset_mesh_memory_over_reservation', ...fields }, 'mesh asset pass held more memory than it reserved')
    else log.info({ event: 'asset_mesh_memory', ...fields }, 'mesh asset pass memory')
  }
  if (!tessellation) return
  const fields = {
    triangles: tessellation.triangles,
    converter_heap_bytes: tessellation.converterHeapBytes,
    js_heap_bytes: tessellation.jsHeapBytes,
    peak_bytes: tessellation.peakBytes,
    reserved_bytes: reserved,
  }
  if (tessellation.peakBytes > reserved)
    log.warn({ event: 'asset_step_memory_over_reservation', ...fields }, 'STEP conversion held more memory than it reserved')
  else log.info({ event: 'asset_step_memory', ...fields }, 'STEP conversion memory')
}

class AssetWriteError extends Error {
  constructor(readonly cause: unknown) {
    super(errorMessage(cause, String(cause)))
  }
}

/** A mesh, or its preview, whose triangles hold more than the whole memory budget, which no reservation can cover. */
function meshOverBudget(error: MeshDemandRefused, limit: number, part: 'model' | 'preview' = 'model') {
  const bytes = part === 'model' ? error.withoutPreview : error.bytes
  const needs =
    part === 'preview'
      ? `a preview of the model’s ${error.triangles} triangles needs`
      : error.triangles
        ? `model’s ${error.triangles} triangles need`
        : 'model needs'
  return new MeshTooLargeError(
    `${needs} ${Math.ceil(bytes / 1024 / 1024)} MiB, more than the ${Math.floor(limit / 1024 / 1024)} MiB asset memory budget`,
    { cause: error },
  )
}

/** A quote, a request form's upload, a plate build, or a sliced file waited longer than it may for room in the asset memory budget. */
export class AssetMemoryBusyError extends Error {
  constructor() {
    super('waited too long for room in the asset memory budget')
  }
}

/** The `Retry-After` a caller that can try again on its own (a slicer, the Bambuddy bridge) gets with a busy answer: the minute the busy message names. */
export const ASSET_MEMORY_BUSY_RETRY_SECONDS = '60'

/** A quote or a request form's upload waited longer than it may for the process's STEP slot. */
export class TessellationBusyError extends Error {
  constructor() {
    super('waited too long for the STEP conversion slot')
  }
}

export class SourceTooLargeError extends Error {
  constructor(
    readonly maxSourceBytes: number,
    sourceBytes: number,
  ) {
    super(`asset source is ${sourceBytes} bytes; generation limit is ${maxSourceBytes} bytes`)
  }
}

async function readAll(asset: { stream: ReadableStream; size: number }, maxBytes: number): Promise<Uint8Array> {
  let output = new Uint8Array(Math.min(asset.size, maxBytes))
  let offset = 0
  const reader = (asset.stream as ReadableStream<Uint8Array>).getReader()
  for (let step = await reader.read(); !step.done; step = await reader.read()) {
    const nextOffset = offset + step.value.length
    if (nextOffset > maxBytes) {
      await reader.cancel()
      throw new SourceTooLargeError(maxBytes, nextOffset)
    }
    if (nextOffset > output.length) {
      const expanded = new Uint8Array(Math.min(maxBytes, Math.max(nextOffset, output.length * 2, 1)))
      expanded.set(output)
      output = expanded
    }
    output.set(step.value, offset)
    offset += step.value.length
  }
  return offset === output.length ? output : output.slice(0, offset)
}
