import { API_TOKEN_USE_RESOLUTION_MS } from './apiTokens'
import { isTessellatedFormat, meshKey, modelFormat } from './assetKeys'
import { errorSpread, summarizedError, type EstimateError, type PrintError, type RecordedPrint } from './estimateCalibration'
import { quotingPresetFor, type QuotingPreset } from './quotingPresets'
import type { PrintType } from './types'

/**
 * Slicer estimates: an optional slicer worker, connected with an `estimate` API token, claims one request at a time,
 * slices its model with the request's quoting preset, and posts back the estimated time and material. There is no
 * queue to fill: each claim picks the newest request whose estimate is missing or stale, so a new model, a changed
 * preset, or a crashed worker needs nothing to enqueue it again.
 */

/** How long a claim holds its request before another claim may take it; the worker's own hard timeout is shorter. */
export const ESTIMATE_LEASE_MS = 10 * 60_000
/** Claims whose lease ran out before a request is given up as `abandoned` for its current model and preset. */
export const MAX_ESTIMATE_ATTEMPTS = 3
/** How many open requests a claim reads at a time, newest first, as it looks for one that needs estimating. */
export const ESTIMATE_CANDIDATE_LIMIT = 200

/** Why a worker could not estimate; each is final for that model and preset. */
export const ESTIMATE_FAILURE_CODES = ['unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error'] as const
export type EstimateFailureCode = (typeof ESTIMATE_FAILURE_CODES)[number] | 'abandoned'
export const MAX_ESTIMATE_FAILURE_DETAIL_LENGTH = 500
export const MAX_ENGINE_VERSION_LENGTH = 64
/** Thirty days of printing and a hundred kilograms are past any one model, so a larger figure is a worker's mistake. */
export const MAX_ESTIMATE_SECONDS = 30 * 24 * 60 * 60
export const MAX_ESTIMATE_GRAMS = 100_000

/** The model formats a worker slices as they are; a CAD model is sliced from the STL tessellated from it. */
const SLICED_FORMATS = new Set(['stl', 'obj'])

export type EstimateJobStatus = 'claimed' | 'done' | 'failed'

/** A request's slicer estimate: the latest claim on it, and what came of it. */
export type EstimateJob = {
  /** A new ID for every claim, so a result for a claim that was superseded is refused. */
  id: string
  requestId: string
  presetId: string
  /** The preset's digest at the claim; the estimate is stale once the preset's profiles change. */
  presetDigest: string
  /** The model asset sliced; the estimate is stale once the model moves, and is deleted when it is replaced in place. */
  modelPath: string
  /**
   * The request's model revision at the claim (see `requests.model_revision`): the estimate describes that model, so it
   * is stale once the request has another, and is compared only with plates the same model printed.
   */
  modelRevision: number
  status: EstimateJobStatus
  attempts: number
  claimedAt: number
  leaseExpiresAt: number
  seconds?: number
  grams?: number
  engineVersion?: string
  failureCode?: EstimateFailureCode
  failureDetail?: string
  completedAt?: number
}

/** An open request as a claim sees it, with its estimate row if it has one. */
export type EstimateCandidate = {
  requestId: string
  filePath?: string
  meshPath?: string
  printerId?: string
  requestedPrintType?: PrintType
  /** Rises with each model the request gets, so an estimate or plate of an earlier one can tell it is not current. */
  modelRevision: number
  job?: EstimateJob
}

/**
 * The asset a worker slices for a request: an STL or OBJ as uploaded, or a CAD model's tessellated STL once it is the
 * mesh of the model the request has now. A mesh kept from another file, as a request whose model was put on twice at once
 * could have been left with, is never sliced for it.
 */
export function estimateModelPath(request: { filePath?: string; meshPath?: string }) {
  if (!request.filePath) return undefined
  const format = modelFormat(request.filePath)
  if (isTessellatedFormat(format)) return request.meshPath === meshKey(request.filePath) ? request.meshPath : undefined
  return format && SLICED_FORMATS.has(format) ? request.filePath : undefined
}

/** Whether an estimate row was made for this model and preset, so a new claim would only repeat it. */
export function estimateIsCurrent(job: EstimateJob, { preset, modelPath, modelRevision }: EstimateTarget) {
  return (
    job.presetId === preset.id && job.presetDigest === preset.digest && job.modelPath === modelPath && job.modelRevision === modelRevision
  )
}

export type EstimateClaim = {
  requestId: string
  presetId: string
  presetDigest: string
  modelPath: string
  modelRevision: number
  attempts: number
}

/** The model a request is estimated from, at its revision, and the preset it is sliced with. */
export type EstimateTarget = { modelPath: string; modelRevision: number; preset: Pick<QuotingPreset, 'id' | 'digest'> }

/**
 * What a request is estimated with as it stands: the model a worker slices and the preset it is sliced with. Undefined
 * when it prints in resin, has no model a worker slices, or has no preset. A filament or unknown print type is
 * estimated: presets are for filament printers, and a workspace with one prints filament.
 */
export function estimateTarget(
  request: Omit<EstimateCandidate, 'requestId' | 'job'>,
  presets: QuotingPreset[],
  printTypes: Map<string, PrintType>,
): (EstimateTarget & { preset: QuotingPreset }) | undefined {
  const printType = (request.printerId && printTypes.get(request.printerId)) || request.requestedPrintType
  if (printType === 'resin') return undefined
  const modelPath = estimateModelPath(request)
  const preset = modelPath && quotingPresetFor(request, presets)
  return modelPath && preset ? { modelPath, modelRevision: request.modelRevision, preset } : undefined
}

/**
 * The next request to estimate, newest first, and the claims that ran out of attempts, which are given up as
 * `abandoned`. A request is skipped when it has nothing to estimate with (see `estimateTarget`), or has a current
 * estimate that is done, failed, or still held by a live claim.
 */
export function nextEstimateClaim(
  candidates: EstimateCandidate[],
  presets: QuotingPreset[],
  printTypes: Map<string, PrintType>,
  now: number,
): { claim?: EstimateClaim; abandoned: string[] } {
  const abandoned: string[] = []
  for (const candidate of candidates) {
    const target = estimateTarget(candidate, presets, printTypes)
    if (!target) continue
    const { modelPath, modelRevision, preset } = target
    const { job } = candidate
    const current = job && estimateIsCurrent(job, target)
    let attempts = 1
    if (job && current) {
      if (job.status !== 'claimed' || job.leaseExpiresAt > now) continue
      if (job.attempts >= MAX_ESTIMATE_ATTEMPTS) {
        abandoned.push(job.id)
        continue
      }
      attempts = job.attempts + 1
    }
    return {
      claim: { requestId: candidate.requestId, presetId: preset.id, presetDigest: preset.digest, modelPath, modelRevision, attempts },
      abandoned,
    }
  }
  return { abandoned }
}

/** What a worker posts once it has sliced a claimed model. */
export type EstimateResult = { seconds: number; grams: number; engineVersion: string; presetDigest: string }

/** What a worker posts when it could not slice a claimed model. */
export type EstimateFailure = { code: (typeof ESTIMATE_FAILURE_CODES)[number]; detail?: string; engineVersion?: string }

/**
 * How long after its last call a worker still counts as connected. A worker calls nothing while it slices, for up to a
 * claim's lease, and its token records a use at most once a minute.
 */
export const WORKER_SEEN_WINDOW_MS = ESTIMATE_LEASE_MS + API_TOKEN_USE_RESOLUTION_MS

/** Whether a worker whose token was last used at `lastUsedAt` is still connected at `now`. */
export function workerConnected(lastUsedAt: number | undefined, now: number) {
  return lastUsedAt !== undefined && now - lastUsedAt <= WORKER_SEEN_WINDOW_MS
}

/** A request's slicer estimate as its details show it, for the model and preset it would be estimated with now. */
export type RequestSlicerEstimate = { presetId: string } & (
  | { status: 'waiting' }
  | { status: 'slicing' }
  | { status: 'done'; seconds: number; grams: number; engineVersion?: string; completedAt?: number }
  | { status: 'failed'; failureCode: EstimateFailureCode }
)

/**
 * Where a request's slicer estimate stands: undefined when nothing estimates it (see `estimateTarget`), else its estimate
 * row when that row was made for the model and preset it has now, or waiting for a worker to claim it. An archived
 * request is never claimed, so it shows only an estimate it already has.
 */
export function requestSlicerEstimate(
  request: Omit<EstimateCandidate, 'requestId' | 'job'> & { archived?: boolean },
  job: EstimateJob | undefined,
  presets: QuotingPreset[],
  printTypes: Map<string, PrintType>,
  now: number,
): RequestSlicerEstimate | undefined {
  const target = estimateTarget(request, presets, printTypes)
  if (!target) return undefined
  const presetId = target.preset.id
  const current = job && estimateIsCurrent(job, target) ? job : undefined
  if (current?.status === 'done' && current.seconds !== undefined && current.grams !== undefined)
    return {
      presetId,
      status: 'done',
      seconds: current.seconds,
      grams: current.grams,
      ...(current.engineVersion !== undefined && { engineVersion: current.engineVersion }),
      ...(current.completedAt !== undefined && { completedAt: current.completedAt }),
    }
  if (current?.status === 'failed' && current.failureCode) return { presetId, status: 'failed', failureCode: current.failureCode }
  if (request.archived) return undefined
  return { presetId, status: current?.status === 'claimed' && current.leaseExpiresAt > now ? 'slicing' : 'waiting' }
}

/** How many of a workspace's estimate rows were made with one preset digest, by outcome. */
export type EstimateJobCount = {
  presetId: string
  presetDigest: string
  status: EstimateJobStatus
  failureCode?: EstimateFailureCode
  count: number
}

/** What one quoting preset's estimates came to, for its current profiles. */
export type PresetEstimateReport = {
  presetId: string
  /** Requests it has estimated with its current profiles. */
  estimated: number
  /** Requests it could not estimate with its current profiles, by why. */
  failed: Partial<Record<EstimateFailureCode, number>>
  /**
   * How far its estimates land from the recorded plates of the same prints, beside how far the geometry estimate lands
   * on those prints, so the two are measured on the same work. Neither was fitted on those plates: the geometry estimate
   * of each print is calibrated without its own request's plates.
   */
  accuracy: { slicer: EstimateError; geometry: EstimateError }
  /**
   * The median error of each estimate over the same prints: those of the measured ones the geometry estimate has a
   * figure for, by measure. The accuracy beside it shows each estimate on every print it measured, so the two medians
   * there can come from different prints; these cannot.
   */
  paired: Record<'minutes' | 'material', PairedError>
}

/** Both estimates' median errors over `prints` prints that each measured; without a print, neither median. */
export type PairedError = { prints: number; slicer?: number; geometry?: number }

/**
 * Each preset's estimates for its current profiles, and their error against recorded plates: every recorded filament
 * print (per copy, see `recordedPrints`) whose request the preset estimated, its time against the slicer's seconds and
 * its material against the slicer's grams. `geometryErrors` measures the geometry estimate on each of the same prints,
 * in their order, as on new work (see `heldOutPrintErrors`).
 * Estimates made with a preset's earlier profiles are left out, as they say nothing of how it slices now.
 * A print counts only beside an estimate of the model revision it printed, and only when that revision is verified: a
 * plate stored before the revision rose on every model change can share it with a model it never printed.
 */
export function presetEstimateReports(
  presets: QuotingPreset[],
  counts: EstimateJobCount[],
  jobs: EstimateJob[],
  prints: RecordedPrint[],
  geometryErrors: (prints: RecordedPrint[]) => PrintError[],
): PresetEstimateReport[] {
  const jobByRequest = new Map(jobs.map((job) => [job.requestId, job]))
  return presets.map((preset) => {
    const own = counts.filter(({ presetId, presetDigest }) => presetId === preset.id && presetDigest === preset.digest)
    const failed: PresetEstimateReport['failed'] = {}
    for (const { status, failureCode, count } of own)
      if (status === 'failed' && failureCode) failed[failureCode] = (failed[failureCode] ?? 0) + count
    const compared = prints.flatMap((print) => {
      const job = jobByRequest.get(print.requestId)
      const sliced =
        print.printType === 'filament' &&
        job?.status === 'done' &&
        job.presetId === preset.id &&
        job.presetDigest === preset.digest &&
        // The plate and the estimate must describe the same model: the two are read apart, and a model can be replaced
        // and estimated again between the reads.
        job.modelRevision === print.modelRevision &&
        // A plate stored before every model change raised the revision can share its revision with another model.
        print.modelRevisionVerified &&
        job.seconds !== undefined &&
        job.grams !== undefined
      return sliced ? [{ print, minutes: job.seconds! / 60, grams: job.grams! }] : []
    })
    const slicer: PrintError[] = compared.map(({ print, minutes, grams }) => ({
      minutes: Math.abs(minutes - print.minutes) / print.minutes,
      material: Math.abs(grams - print.amount) / print.amount,
    }))
    const geometry = geometryErrors(compared.map(({ print }) => print))
    const paired = (measure: keyof PrintError): PairedError => {
      const pairs = slicer.flatMap((error, index) => {
        const sliced = error[measure]
        const measured = geometry[index]?.[measure]
        return sliced === undefined || measured === undefined ? [] : [{ sliced, measured }]
      })
      const sliced = errorSpread(pairs.map((pair) => pair.sliced))?.median
      const measured = errorSpread(pairs.map((pair) => pair.measured))?.median
      return {
        prints: pairs.length,
        ...(sliced !== undefined && { slicer: sliced }),
        ...(measured !== undefined && { geometry: measured }),
      }
    }
    return {
      presetId: preset.id,
      estimated: own.filter(({ status }) => status === 'done').reduce((total, { count }) => total + count, 0),
      failed,
      accuracy: { slicer: summarizedError(slicer), geometry: summarizedError(geometry) },
      paired: { minutes: paired('minutes'), material: paired('material') },
    }
  })
}
