/**
 * Estimates STL Quest's queued prints with a real slicer engine and the quoting presets an operator approved. It asks
 * STL Quest for work with a slicer worker token, downloads the claimed model, slices it in a scratch folder with a time
 * limit and a memory cap, and posts back only the estimated seconds and grams, or why it could not. It only estimates:
 * the toolpaths it slices are deleted with the scratch folder, nothing it makes is ever printed, and it never talks to a
 * printer. It only connects out. Node runs this file directly, so it uses only erasable TypeScript.
 */

import { createWriteStream, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  EnginePresets,
  EstimateFailure,
  PROFILE_KINDS,
  resolveProfile,
  runEngine,
  type EngineRunner,
  type Estimate,
  type Profiles,
} from './engine.ts'

/** A slicer worker token starts with this; any other token cannot claim estimates. */
export const TOKEN_PREFIX = 'stlq_slicer_'
/** The engine STL Quest names in a preset, and the only one this image carries. */
export const ENGINE = 'orcaslicer'
/** STL Quest holds a claim this long; a slice must end well before it, or its result is refused. */
const LEASE_MS = 10 * 60_000
/** Room in the lease for the download and the result after the engine stops. */
const LEASE_MARGIN_MS = 60_000
/** How long one call to STL Quest may take, and so the part of a claim kept back for posting its outcome. */
const REQUEST_TIMEOUT_MS = 60_000
const MAX_BACKOFF_MS = 5 * 60_000

export type Config = {
  claimUrl: string
  /** The origin a claim's model path is resolved against. */
  origin: string
  token: string
  idleMs: number
  modelMaxBytes: number
  engine: EngineRunner
  engineVersion: string
  presetsDir: string
  workDir: string
}

type Environment = Record<string, string | undefined>

export function readConfig(environment: Environment): Config {
  const required = (name: string) => {
    const value = environment[name]?.trim()
    if (!value) throw new Error(`${name} is required`)
    return value
  }
  const appUrl = new URL(required('STLQUEST_URL'))
  if (
    appUrl.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname) &&
    environment.STLQUEST_ALLOW_HTTP !== 'true'
  )
    throw new Error('STLQUEST_URL must use https, or set STLQUEST_ALLOW_HTTP=true for STL Quest on a trusted network')
  const token = required('STLQUEST_TOKEN')
  if (!token.startsWith(TOKEN_PREFIX))
    throw new Error(`STLQUEST_TOKEN must be a slicer worker token, which starts with ${TOKEN_PREFIX}; create one under Settings → API`)
  const positive = (name: string, fallback: number) => {
    const value = Number(environment[name] ?? fallback)
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
    return value
  }
  const timeoutMs = positive('SLICE_TIMEOUT_SECONDS', 300) * 1_000
  if (timeoutMs > LEASE_MS - LEASE_MARGIN_MS)
    throw new Error(
      `SLICE_TIMEOUT_SECONDS must be at most ${(LEASE_MS - LEASE_MARGIN_MS) / 1_000}, so a slice ends while STL Quest holds its claim`,
    )
  const app = appUrl.href.replace(/\/+$/, '')
  return {
    claimUrl: `${app}/api/v1/estimate-jobs`,
    origin: appUrl.origin,
    token,
    idleMs: positive('POLL_SECONDS', 30) * 1_000,
    modelMaxBytes: positive('MODEL_MAX_MB', 512) * 2 ** 20,
    engine: {
      command: environment.ORCA_SLICER?.trim() || '/opt/orca/AppRun',
      limits: { timeoutMs, memoryBytes: positive('SLICE_MEMORY_MB', 2_048) * 2 ** 20 },
    },
    engineVersion: environment.ORCA_VERSION?.trim() || 'unknown',
    presetsDir: environment.ORCA_PROFILES?.trim() || '/opt/orca-profiles',
    workDir: environment.WORK_DIR?.trim() || os.tmpdir(),
  }
}

/** A claim as STL Quest answers it. */
export type Claim = {
  id: string
  attempt: number
  leaseExpiresAt: string
  model: { format: string; url: string }
  preset: { id: string; name: string; engine: string; digest: string; profiles: Partial<Record<string, unknown>> }
}

/**
 * A claim with the time, on this machine's clock, by which its download and slice must end so its outcome is posted
 * while STL Quest still holds the claim.
 */
export type Job = Claim & { deadlineMs: number }

export type Log = (message: string) => void

/** STL Quest asked to wait this long before the next call. */
export class RetryLater extends Error {
  delayMs: number
  constructor(delayMs: number) {
    super(`STL Quest asked to wait ${Math.round(delayMs / 1_000)}s`)
    this.delayMs = delayMs
  }
}

/**
 * How long a 429 asks the worker to wait. Retry-After holds whole seconds or an HTTP date; a date is counted against
 * STL Quest's own clock, from its Date header, so a clock that differs here does not shorten or stretch the wait.
 */
export function retryAfterMs(headers: Headers, now = Date.now()) {
  const value = headers.get('retry-after')?.trim() ?? ''
  if (/^\d+$/.test(value)) return Number(value) * 1_000
  const until = Date.parse(value)
  if (!Number.isFinite(until)) return 60_000
  const serverNow = Date.parse(headers.get('date') ?? '')
  return Math.max(0, until - (Number.isFinite(serverNow) ? serverNow : now))
}

/** Calls STL Quest with the token. A status in `passed` comes back for the caller to read; any other failure throws. */
async function stlQuest(
  config: Config,
  method: 'GET' | 'POST',
  url: string,
  fetcher: typeof fetch,
  { body, passed = [], signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS) }: { body?: unknown; passed?: number[]; signal?: AbortSignal } = {},
) {
  const response = await fetcher(url, {
    method,
    headers: { authorization: `Bearer ${config.token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal,
  })
  if (response.ok || passed.includes(response.status)) return response
  const reason = await response.text().catch(() => '')
  if (response.status === 401) throw new Error('STL Quest refused the token; create a slicer worker token under Settings → API')
  if (response.status === 403) throw new Error('STL Quest refused the token for estimates; it must be a slicer worker token')
  if (response.status === 429) throw new RetryLater(retryAfterMs(response.headers))
  throw new Error(`STL Quest answered ${response.status} ${reason.slice(0, 200)}`.trim())
}

/**
 * Claims the next print to estimate, or undefined when STL Quest has nothing to estimate. The claim's lease is measured
 * against STL Quest's own clock, from its Date header, so a clock that differs here does not shorten or stretch it.
 */
export async function claim(config: Config, fetcher: typeof fetch = fetch): Promise<Job | undefined> {
  const sentAt = Date.now()
  const response = await stlQuest(config, 'POST', config.claimUrl, fetcher)
  if (response.status === 204) return undefined
  if (response.status !== 201) throw new Error(`STL Quest answered a claim with ${response.status}`)
  const claimed = (await response.json()) as Claim
  const leaseExpiresAt = Date.parse(claimed.leaseExpiresAt)
  const serverNow = Date.parse(response.headers.get('date') ?? '')
  // STL Quest stamped its Date header after this request left, so what was left of the lease then, counted from the
  // send rather than the receipt, never ends the lease later here than it ends there. The header counts whole seconds.
  const leaseEnd = Number.isFinite(serverNow) ? sentAt + (leaseExpiresAt - serverNow) - 1_000 : leaseExpiresAt
  const end = Number.isFinite(leaseEnd) ? Math.min(leaseEnd, sentAt + LEASE_MS) : sentAt + LEASE_MS
  // A minute is kept for posting the outcome, or a third of a short lease, such as a visitor's upload for a public
  // quote gets, so the slice still has the rest.
  // Whole milliseconds, as the engine's timeout takes no fraction.
  return { ...claimed, deadlineMs: end - Math.min(REQUEST_TIMEOUT_MS, Math.ceil((end - sentAt) / 3)) }
}

/**
 * Downloads a claim's model into `file`, refusing one past `config.modelMaxBytes`. Its address must stay on STL Quest's
 * origin, so the token is never sent anywhere else. `signal` bounds the whole transfer, not only the answer's headers.
 */
export async function downloadModel(config: Config, job: Claim, file: string, fetcher: typeof fetch = fetch, signal?: AbortSignal) {
  const url = new URL(job.model.url, config.origin)
  if (url.origin !== config.origin) throw new Error('STL Quest named a model on another origin')
  const response = await stlQuest(config, 'GET', url.href, fetcher, { ...(signal && { signal }) })
  if (!response.body) throw new Error('STL Quest sent no model')
  const declared = Number(response.headers.get('content-length'))
  if (declared > config.modelMaxBytes) throw tooLarge(config)
  let received = 0
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length
      done(received > config.modelMaxBytes ? tooLarge(config) : null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), limit, createWriteStream(file))
}

function tooLarge(config: Config) {
  return new EstimateFailure('unsupported_model', `the model is larger than ${Math.round(config.modelMaxBytes / 2 ** 20)} MiB`)
}

/**
 * Posts an estimate, or why there is none. STL Quest answers 404 or 409 when the claim was replaced, finished, or
 * outlived, or its request changed: the request is claimed again with what it has now, so the answer is dropped.
 */
export async function report(config: Config, job: Claim, outcome: Estimate | EstimateFailure, fetcher: typeof fetch = fetch) {
  const url = `${config.claimUrl}/${encodeURIComponent(job.id)}/${outcome instanceof EstimateFailure ? 'failure' : 'result'}`
  const body =
    outcome instanceof EstimateFailure
      ? { code: outcome.code, ...(outcome.message && { detail: outcome.message.slice(0, 500) }), engineVersion: config.engineVersion }
      : {
          seconds: outcome.seconds,
          grams: outcome.grams,
          engineVersion: outcome.engineVersion ?? config.engineVersion,
          presetDigest: job.preset.digest,
        }
  const response = await stlQuest(config, 'POST', url, fetcher, { body, passed: [404, 409] })
  return response.status === 404 || response.status === 409 ? 'stale' : 'stored'
}

/** Slices a model with resolved profiles, stopping as timed out after `timeoutMs`. */
export type Slicer = (scratch: string, modelFile: string, profiles: Profiles, timeoutMs: number) => Promise<Estimate>

/**
 * Estimates one claim in a fresh scratch folder and reports the outcome; the folder is deleted whatever happens. A
 * claim the worker cannot use, such as another engine's preset or a model it cannot slice, is reported as a failure; a
 * failure to reach STL Quest throws, and the claim's lease runs out for the next poll to take it again.
 */
export async function estimate(
  config: Config,
  job: Job,
  presets: EnginePresets,
  slice: Slicer,
  { fetcher = fetch, log = () => {}, signal }: { fetcher?: typeof fetch; log?: Log; signal?: AbortSignal } = {},
) {
  const scratch = await fs.mkdtemp(path.join(config.workDir, 'estimate-'))
  try {
    let outcome: Estimate | EstimateFailure
    try {
      outcome = await sliceClaim(config, job, presets, slice, scratch, fetcher, log, signal)
    } catch (error) {
      if (!(error instanceof EstimateFailure)) throw error
      outcome = error
    }
    // Stopping kills the engine, which is no failure of the model or preset to report: the claim's lease runs out instead.
    if (signal?.aborted) throw new Error('the worker stopped before the estimate finished')
    const stored = await report(config, job, outcome, fetcher)
    log(
      outcome instanceof EstimateFailure
        ? `estimate ${job.id} failed (${outcome.code}): ${outcome.message}${stored === 'stale' ? ', and STL Quest no longer wanted it' : ''}`
        : `estimate ${job.id}: ${Math.round(outcome.seconds)} s, ${outcome.grams} g${stored === 'stale' ? ', which STL Quest no longer wanted' : ''}`,
    )
    return outcome
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
}

async function sliceClaim(
  config: Config,
  job: Job,
  presets: EnginePresets,
  slice: Slicer,
  scratch: string,
  fetcher: typeof fetch,
  log: Log,
  stop: AbortSignal | undefined,
) {
  if (job.preset.engine !== ENGINE) throw new EstimateFailure('invalid_preset', `this worker runs ${ENGINE}, not ${job.preset.engine}`)
  const format = job.model.format.toLowerCase()
  if (format !== 'stl' && format !== 'obj') throw new EstimateFailure('unsupported_model', `this worker cannot estimate ${format} models`)
  const profiles = {} as Profiles
  for (const kind of PROFILE_KINDS) {
    const { profile, dropped } = await resolveProfile(kind, job.preset.profiles[kind] ?? {}, presets)
    if (dropped.length) log(`preset ${job.preset.id}: left out ${dropped.join(', ')} from its ${kind} profile`)
    profiles[kind] = profile
  }
  const modelFile = path.join(scratch, `model.${format}`)
  const timeLeft = () => job.deadlineMs - Date.now()
  const outOfTime = new EstimateFailure('timeout', 'the model did not download in time to slice it while STL Quest held the claim')
  if (timeLeft() <= 0) throw outOfTime
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(outOfTime), timeLeft())
  try {
    await downloadModel(config, job, modelFile, fetcher, stop ? AbortSignal.any([stop, deadline.signal]) : deadline.signal)
  } catch (error) {
    if (deadline.signal.aborted && !stop?.aborted) throw outOfTime
    throw error
  } finally {
    clearTimeout(timer)
  }
  // The slice ends by the claim's deadline, even when its own limit is longer than what is left of the claim.
  const timeoutMs = Math.min(config.engine.limits.timeoutMs, timeLeft())
  if (timeoutMs <= 0) throw outOfTime
  return await slice(scratch, modelFile, profiles, timeoutMs)
}

/**
 * Claims and estimates prints until `signal` aborts: straight on after an estimate, after `config.idleMs` when there is
 * nothing to estimate, and after a growing delay when STL Quest cannot be reached.
 */
export async function run(
  config: Config,
  signal: AbortSignal,
  { log = console.log, fetcher = fetch, slice }: { log?: Log; fetcher?: typeof fetch; slice?: Slicer } = {},
) {
  const presets = await EnginePresets.load(config.presetsDir)
  const engine: Slicer =
    slice ??
    ((scratch, modelFile, profiles, timeoutMs) =>
      runEngine(
        {
          ...config.engine,
          limits: { ...config.engine.limits, timeoutMs },
          deadline: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        },
        scratch,
        modelFile,
        profiles,
      ))
  log(`slicer worker started: ${ENGINE} ${config.engineVersion}, asking ${config.claimUrl}`)
  let failures = 0
  while (!signal.aborted) {
    let delayMs = 0
    try {
      const job = await claim(config, fetcher)
      if (job) await estimate(config, job, presets, engine, { fetcher, log, signal })
      else delayMs = config.idleMs
      failures = 0
    } catch (error) {
      if (signal.aborted) break
      failures += 1
      delayMs = error instanceof RetryLater ? error.delayMs : Math.min(MAX_BACKOFF_MS, config.idleMs * 2 ** (failures - 1))
      log(`estimating failed, retrying in ${Math.round(delayMs / 1_000)}s: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (delayMs) await wait(delayMs, signal)
  }
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}

if (import.meta.main) {
  let config: Config
  try {
    config = readConfig(process.env)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
  const stop = new AbortController()
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort())
  run(config, stop.signal).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
