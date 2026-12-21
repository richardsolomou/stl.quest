import { modelFormat } from './assetKeys'
import { quotingPresetFor, type QuotingPreset } from './quotingPresets'
import type { EstimateFailureCode, PresetEstimateReport } from './slicerEstimates'

/**
 * Slicer quotes: with the workspace's opt-in, a public quote is priced from the slicer worker's estimate of the
 * visitor's own upload instead of the geometry estimate. The upload is estimated with the preset a request without a
 * printer gets, and only while that preset has proved itself against recorded plates (see `publicQuoteGate`); the form
 * waits a bounded time for the worker and otherwise quotes from geometry, labelled either way.
 */

export const SLICER_QUOTES_SETTING = 'slicer-quotes'

export type SlicerQuoteSettings = { enabled: boolean }

/** The stored setting, off unless an admin turned it on. */
export function storedSlicerQuoteSettings(stored: Partial<SlicerQuoteSettings> | undefined): SlicerQuoteSettings {
  return { enabled: stored?.enabled === true }
}

/** The verified prints a preset's estimates must be measured against before they may price a public quote. */
export const MIN_PUBLIC_QUOTE_PRINTS = 5

/**
 * How long the public form waits for the worker's estimate of an upload, from when the upload was measured. It covers
 * an idle worker's 30-second wait between asks and a slice of a few seconds; past it the form quotes from geometry.
 */
export const SLICER_QUOTE_WAIT_MS = 60_000

/**
 * How often the public form asks again while it waits for the worker: each ask spends the visitor's share of quotes a
 * minute, so the wait spends under half of it.
 */
export const SLICER_QUOTE_POLL_MS = 5_000

/**
 * The preset a visitor's upload is estimated with: the form picks no printer, so it is the one a request without a
 * printer gets, the first active preset for any printer.
 */
export function publicQuotePreset(presets: QuotingPreset[]) {
  return quotingPresetFor({}, presets)
}

/** Whether the public quote preset may price quotes, and when it may not, the first thing it lacks. */
export type PublicQuoteGate =
  | { status: 'ready'; presetId: string }
  | { status: 'no_preset' }
  | { status: 'few_prints'; presetId: string; prints: number }
  | { status: 'less_accurate'; presetId: string; measure: 'minutes' | 'material' }
  | { status: 'no_comparison'; presetId: string; measure: 'minutes' | 'material' }

/**
 * Whether the public quote preset's estimates may price public quotes: it has been measured against at least
 * `MIN_PUBLIC_QUOTE_PRINTS` verified prints (see `presetEstimateReports`), and on those prints its median time and
 * material errors are no worse than the geometry estimate's. Geometry with no error on those prints leaves nothing to
 * compare with, so the preset waits however far off it lands. The gate reads medians only, so one print far off, a plate that failed partway or one paired with the
 * wrong model, moves it by one rank at most; the 90th percentile is shown beside it but never decides.
 */
export function publicQuoteGate(presets: QuotingPreset[], reports: PresetEstimateReport[]): PublicQuoteGate {
  const preset = publicQuotePreset(presets)
  if (!preset) return { status: 'no_preset' }
  const accuracy = reports.find(({ presetId }) => presetId === preset.id)?.accuracy
  const prints = accuracy?.slicer.prints ?? 0
  if (!accuracy || prints < MIN_PUBLIC_QUOTE_PRINTS) return { status: 'few_prints', presetId: preset.id, prints }
  for (const measure of ['minutes', 'material'] as const) {
    const slicer = accuracy.slicer[measure]?.median
    const geometry = accuracy.geometry[measure]?.median
    if (slicer === undefined) return { status: 'few_prints', presetId: preset.id, prints }
    if (geometry === undefined) return { status: 'no_comparison', presetId: preset.id, measure }
    if (slicer > geometry) return { status: 'less_accurate', presetId: preset.id, measure }
  }
  return { status: 'ready', presetId: preset.id }
}

export type GuestEstimateStatus = 'waiting' | 'claimed' | 'done' | 'failed'

/**
 * The slicer estimate of a visitor's upload to the public form, one per upload and deleted with it. It is asked for when
 * the upload is measured, with the public quote preset at that moment; `claimId` is new for every claim a worker makes.
 */
export type GuestEstimate = {
  uploadId: string
  presetId: string
  presetDigest: string
  status: GuestEstimateStatus
  attempts: number
  requestedAt: number
  claimId?: string
  claimedAt?: number
  leaseExpiresAt?: number
  seconds?: number
  grams?: number
  engineVersion?: string
  failureCode?: EstimateFailureCode
  failureDetail?: string
  completedAt?: number
}

/**
 * A claim as a slicer worker reads it, of a request or a guest upload alike: the worker fetches the model in `format` and
 * posts back by `id`.
 */
export type WorkerClaim = { id: string; attempts: number; leaseExpiresAt: number; format: 'stl' | 'obj' }

/** Claims of guest uploads carry this prefix, so the endpoints a worker posts back to tell them from claims of requests. */
const GUEST_CLAIM_PREFIX = 'guest-'

export function guestClaimId() {
  return `${GUEST_CLAIM_PREFIX}${crypto.randomUUID()}`
}

export function isGuestClaimId(id: string) {
  return id.startsWith(GUEST_CLAIM_PREFIX)
}

/** The formats a worker slices a guest upload in: as uploaded, since a guest upload keeps no tessellated mesh. */
const GUEST_SLICED_FORMATS = new Set(['stl', 'obj'])

export function guestEstimateFormat(fileName: string) {
  const format = modelFormat(fileName)
  return format && GUEST_SLICED_FORMATS.has(format) ? (format as 'stl' | 'obj') : undefined
}

/** Whether a guest estimate was asked for with the preset that prices public quotes now, so its figures still apply. */
export function guestEstimateIsCurrent(estimate: GuestEstimate, presets: QuotingPreset[]) {
  const preset = publicQuotePreset(presets)
  return preset !== undefined && estimate.presetId === preset.id && estimate.presetDigest === preset.digest
}

/**
 * What prices a public quote: the worker's estimate of the upload; the geometry estimate, as without slicer quotes, or
 * `unavailable` when the worker's estimate was asked for and cannot price the quote; or neither yet, while it may come.
 */
export type PublicQuoteEstimate =
  | { source: 'slicer'; minutes: number; grams: number }
  | { source: 'geometry' }
  | { source: 'unavailable' }
  | { source: 'pending' }

/**
 * What prices a quote of an upload whose guest estimate is `estimate`: its figures once the worker posted them for the
 * preset that prices quotes now; `pending` while the worker may still post them within `SLICER_QUOTE_WAIT_MS` of the
 * request and the caller can wait; `unavailable` once it failed, the wait ran out, or the preset changed since; and the
 * geometry estimate when none was asked for, as for a model the worker does not slice or a preset short of its gate.
 */
export function publicQuoteEstimate(
  estimate: GuestEstimate | undefined,
  presets: QuotingPreset[],
  now: number,
  { wait }: { wait: boolean },
): PublicQuoteEstimate {
  if (!estimate) return { source: 'geometry' }
  if (!guestEstimateIsCurrent(estimate, presets)) return { source: 'unavailable' }
  if (estimate.status === 'done' && estimate.seconds !== undefined && estimate.grams !== undefined)
    return { source: 'slicer', minutes: estimate.seconds / 60, grams: estimate.grams }
  if (!wait || estimate.status === 'failed' || estimate.status === 'done') return { source: 'unavailable' }
  const slicing = estimate.status === 'claimed' && estimate.leaseExpiresAt !== undefined && estimate.leaseExpiresAt > now
  return slicing || guestEstimateClaimable(estimate, now) ? { source: 'pending' } : { source: 'unavailable' }
}

/**
 * Whether a worker may claim a guest estimate now: it waits, and the visitor is still within the wait. A claim's lease
 * ends with the wait (see `nextGuestEstimateClaim`), so an estimate is claimed once, and one past the wait is left alone
 * as no quote waits for it any longer.
 */
function guestEstimateClaimable(estimate: GuestEstimate, now: number) {
  return estimate.status === 'waiting' && now < estimate.requestedAt + SLICER_QUOTE_WAIT_MS
}

/**
 * The guest estimate a worker claims next, the longest-waiting first, ahead of any request, since a visitor waits on
 * it. Only an estimate asked for with the preset that prices quotes now is claimed. Its lease ends when the form stops
 * waiting, so a result can only land while it may still change what the visitor is shown, and the request they then
 * submit stores the estimate they saw.
 */
export function nextGuestEstimateClaim(estimates: GuestEstimate[], presets: QuotingPreset[], now: number) {
  const claimable = estimates.filter((estimate) => guestEstimateClaimable(estimate, now) && guestEstimateIsCurrent(estimate, presets))
  const next = claimable.sort((left, right) => left.requestedAt - right.requestedAt || left.uploadId.localeCompare(right.uploadId))[0]
  return next && { uploadId: next.uploadId, leaseExpiresAt: next.requestedAt + SLICER_QUOTE_WAIT_MS }
}
