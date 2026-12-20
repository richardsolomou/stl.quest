import { isTessellatedFormat, modelFormat } from './assetKeys'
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
  job?: EstimateJob
}

/** The asset a worker slices for a request: an STL or OBJ as uploaded, or a CAD model's tessellated STL. */
export function estimateModelPath(request: { filePath?: string; meshPath?: string }) {
  if (!request.filePath) return undefined
  const format = modelFormat(request.filePath)
  if (isTessellatedFormat(format)) return request.meshPath
  return format && SLICED_FORMATS.has(format) ? request.filePath : undefined
}

/** Whether an estimate row was made for this model and preset, so a new claim would only repeat it. */
export function estimateIsCurrent(job: EstimateJob, preset: Pick<QuotingPreset, 'id' | 'digest'>, modelPath: string) {
  return job.presetId === preset.id && job.presetDigest === preset.digest && job.modelPath === modelPath
}

export type EstimateClaim = { requestId: string; presetId: string; presetDigest: string; modelPath: string; attempts: number }

/**
 * What a request is estimated with as it stands: the model a worker slices and the preset it is sliced with. Undefined
 * when it prints in resin, has no model a worker slices, or has no preset. A filament or unknown print type is
 * estimated: presets are for filament printers, and a workspace with one prints filament.
 */
export function estimateTarget(
  request: Omit<EstimateCandidate, 'requestId' | 'job'>,
  presets: QuotingPreset[],
  printTypes: Map<string, PrintType>,
): { modelPath: string; preset: QuotingPreset } | undefined {
  const printType = (request.printerId && printTypes.get(request.printerId)) || request.requestedPrintType
  if (printType === 'resin') return undefined
  const modelPath = estimateModelPath(request)
  const preset = modelPath && quotingPresetFor(request, presets)
  return modelPath && preset ? { modelPath, preset } : undefined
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
    const { modelPath, preset } = target
    const { job } = candidate
    const current = job && estimateIsCurrent(job, preset, modelPath)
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
      claim: { requestId: candidate.requestId, presetId: preset.id, presetDigest: preset.digest, modelPath, attempts },
      abandoned,
    }
  }
  return { abandoned }
}

/** What a worker posts once it has sliced a claimed model. */
export type EstimateResult = { seconds: number; grams: number; engineVersion: string; presetDigest: string }

/** What a worker posts when it could not slice a claimed model. */
export type EstimateFailure = { code: (typeof ESTIMATE_FAILURE_CODES)[number]; detail?: string; engineVersion?: string }
