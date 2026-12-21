import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnginePresets, EstimateFailure } from './engine'
import {
  claim,
  downloadModel,
  estimate,
  readConfig,
  report,
  RetryLater,
  retryAfterMs,
  run,
  type Claim,
  type Config,
  type Job,
  type Slicer,
} from './worker'

const environment = { STLQUEST_URL: 'https://prints.example.com/stlquest/', STLQUEST_TOKEN: 'stlq_slicer_token' }

let temp: string
let config: Config
let presets: EnginePresets
beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'slicer-worker-test-'))
  const root = path.join(temp, 'profiles')
  await fs.mkdir(path.join(root, 'V', 'process'), { recursive: true })
  await fs.writeFile(
    path.join(root, 'V', 'process', 'base.json'),
    JSON.stringify({ name: 'base', layer_height: '0.2', post_process: ['x'] }),
  )
  await fs.writeFile(path.join(root, 'V.json'), JSON.stringify({ process_list: [{ name: 'base', sub_path: 'process/base.json' }] }))
  const work = path.join(temp, 'work')
  await fs.mkdir(work)
  config = { ...readConfig(environment), presetsDir: root, workDir: work }
  presets = await EnginePresets.load(root)
})
afterEach(async () => {
  await fs.rm(temp, { recursive: true, force: true })
})

const claimed: Claim = {
  id: 'job 1',
  attempt: 1,
  leaseExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  model: { format: 'stl', url: '/stlquest/api/v1/estimate-jobs/job%201/model' },
  preset: {
    id: 'preset-1',
    name: 'A1',
    engine: 'orcaslicer',
    digest: 'digest-1',
    profiles: { machine: { name: 'm' }, process: { inherits: 'base', wall_loops: '3' }, filament: { name: 'f' } },
  },
}
/** The claim as the worker holds it, with most of its lease left. */
const job: Job = { ...claimed, deadlineMs: Date.now() + 9 * 60_000 }

type Call = { url: string; method: string; authorization: string | null; body?: unknown }

/** A stand-in for STL Quest: answers each call with the next response `answer` gives, and records every call. */
function stlQuest(answer: (call: Call, signal?: AbortSignal | null) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).get('authorization'),
      ...(typeof init?.body === 'string' && { body: JSON.parse(init.body) }),
    }
    calls.push(call)
    return await answer(call, init?.signal)
  }) as typeof fetch
  return { fetcher, calls }
}

const model = Buffer.from('solid model')
const serve = (call: Call) =>
  call.url.endsWith('/model')
    ? new Response(model)
    : call.url.endsWith('/estimate-jobs')
      ? Response.json(claimed, { status: 201 })
      : Response.json({})

describe('readConfig', () => {
  it('asks for work under STL Quest’s address, base path included, and resolves model paths against its origin', () => {
    expect(readConfig(environment)).toMatchObject({
      claimUrl: 'https://prints.example.com/stlquest/api/v1/estimate-jobs',
      origin: 'https://prints.example.com',
      token: 'stlq_slicer_token',
      idleMs: 30_000,
      modelMaxBytes: 512 * 2 ** 20,
      engine: { command: '/opt/orca/AppRun', limits: { timeoutMs: 300_000, memoryBytes: 2_048 * 2 ** 20 } },
      presetsDir: '/opt/orca-profiles',
    })
  })

  it('needs STL Quest’s address and a slicer worker token', () => {
    expect(() => readConfig({ STLQUEST_TOKEN: 'stlq_slicer_token' })).toThrow('STLQUEST_URL is required')
    expect(() => readConfig({ STLQUEST_URL: 'https://stl.quest' })).toThrow('STLQUEST_TOKEN is required')
    expect(() => readConfig({ ...environment, STLQUEST_TOKEN: 'stlq_api_token' })).toThrow('must be a slicer worker token')
  })

  it('refuses plain HTTP to another host, which would send the token in the clear', () => {
    expect(() => readConfig({ ...environment, STLQUEST_URL: 'http://stl.quest' })).toThrow('must use https')
    expect(readConfig({ ...environment, STLQUEST_URL: 'http://stl.quest', STLQUEST_ALLOW_HTTP: 'true' }).origin).toBe('http://stl.quest')
    expect(readConfig({ ...environment, STLQUEST_URL: 'http://localhost:3000' }).claimUrl).toBe(
      'http://localhost:3000/api/v1/estimate-jobs',
    )
  })

  it('takes the limits from the environment and keeps a slice within STL Quest’s claim', () => {
    const limits = readConfig({
      ...environment,
      SLICE_TIMEOUT_SECONDS: '540',
      SLICE_MEMORY_MB: '1024',
      POLL_SECONDS: '5',
      MODEL_MAX_MB: '64',
    })
    expect(limits).toMatchObject({
      idleMs: 5_000,
      modelMaxBytes: 64 * 2 ** 20,
      engine: { limits: { timeoutMs: 540_000, memoryBytes: 2 ** 30 } },
    })
    expect(() => readConfig({ ...environment, SLICE_TIMEOUT_SECONDS: '541' })).toThrow('at most 540')
    for (const value of ['0', '-1', 'soon']) expect(() => readConfig({ ...environment, SLICE_MEMORY_MB: value })).toThrow('positive number')
  })
})

describe('claim', () => {
  it('posts with the token and reads a claim, or nothing to do', async () => {
    const answered = stlQuest(() => Response.json(claimed, { status: 201 }))
    expect(await claim(config, answered.fetcher)).toMatchObject(claimed)
    expect(answered.calls).toEqual([{ url: config.claimUrl, method: 'POST', authorization: 'Bearer stlq_slicer_token' }])
    expect(await claim(config, stlQuest(() => new Response(null, { status: 204 })).fetcher)).toBeUndefined()
  })

  it('ends the job a minute before the lease, measured on STL Quest’s clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.parse('2026-12-20T12:00:00Z'))
      // STL Quest's clock runs an hour behind this machine's, and it leases the claim for 5 minutes.
      const lease = { ...claimed, leaseExpiresAt: '2026-12-20T11:05:00.000Z' }
      const answered = stlQuest(() => Response.json(lease, { status: 201, headers: { date: 'Sun, 20 Dec 2026 11:00:00 GMT' } }))
      // A minute for the outcome, and a second for the Date header's whole seconds.
      expect((await claim(config, answered.fetcher))?.deadlineMs).toBe(Date.parse('2026-12-20T12:03:59Z'))
      // Without a Date header, the lease is read on this machine's clock.
      const local = stlQuest(() => Response.json({ ...claimed, leaseExpiresAt: '2026-12-20T12:03:00.000Z' }, { status: 201 }))
      expect((await claim(config, local.fetcher))?.deadlineMs).toBe(Date.parse('2026-12-20T12:02:00Z'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a third of a short lease for the outcome, so a visitor’s upload still has time to slice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.parse('2026-12-20T12:00:00Z'))
      // A public quote's claim ends when the form stops waiting: here, 45 s after STL Quest answered.
      const lease = { ...claimed, id: 'guest-1', leaseExpiresAt: '2026-12-20T12:00:45.000Z' }
      const answered = stlQuest(() => Response.json(lease, { status: 201, headers: { date: 'Sun, 20 Dec 2026 12:00:00 GMT' } }))
      // 44 s once the Date header's whole seconds are taken off, a third of it kept for the outcome, in whole milliseconds.
      expect((await claim(config, answered.fetcher))?.deadlineMs).toBe(Date.parse('2026-12-20T12:00:44Z') - 14_667)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never ends the job after the lease when the claim is slow to arrive', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.parse('2026-12-20T12:00:00Z'))
      // The request takes 40 s to reach STL Quest, an hour behind, which leases the claim for 10 minutes from then; its
      // answer takes 40 s more to come back. Here, the lease so ends at 12:10:40.
      const answered = stlQuest(() => {
        vi.setSystemTime(Date.now() + 40_000)
        const lease = { ...claimed, leaseExpiresAt: '2026-12-20T11:10:40.000Z' }
        const response = Response.json(lease, { status: 201, headers: { date: 'Sun, 20 Dec 2026 11:00:40 GMT' } })
        vi.setSystemTime(Date.now() + 40_000)
        return response
      })
      const deadlineMs = (await claim(config, answered.fetcher))!.deadlineMs
      expect(deadlineMs + 60_000).toBeLessThanOrEqual(Date.parse('2026-12-20T12:10:40Z'))
      expect(deadlineMs).toBe(Date.parse('2026-12-20T12:08:59Z'))
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads Retry-After as seconds or as a date on STL Quest's clock, and waits a minute when it cannot", () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const wait = (headers: Record<string, string>) => retryAfterMs(new Headers(headers), now)
    expect(wait({ 'retry-after': '7' })).toBe(7_000)
    expect(wait({ 'retry-after': 'Sun, 20 Dec 2026 12:00:45 GMT' })).toBe(45_000)
    expect(wait({ 'retry-after': 'Sun, 20 Dec 2026 12:00:45 GMT', date: 'Sun, 20 Dec 2026 11:59:55 GMT' })).toBe(50_000)
    expect(wait({ 'retry-after': 'Sun, 20 Dec 2026 11:59:00 GMT' })).toBe(0)
    expect(wait({ 'retry-after': 'soon' })).toBe(60_000)
    expect(wait({})).toBe(60_000)
  })

  it('says how to fix a refused token, and waits as long as STL Quest asks', async () => {
    await expect(claim(config, stlQuest(() => new Response(null, { status: 401 })).fetcher)).rejects.toThrow('create a slicer worker token')
    await expect(claim(config, stlQuest(() => new Response(null, { status: 403 })).fetcher)).rejects.toThrow(
      'must be a slicer worker token',
    )
    const slowDown = await claim(
      config,
      stlQuest(() => new Response(null, { status: 429, headers: { 'retry-after': '7' } })).fetcher,
    ).catch((error: unknown) => error)
    expect(slowDown).toBeInstanceOf(RetryLater)
    expect((slowDown as RetryLater).delayMs).toBe(7_000)
    const until = await claim(
      config,
      stlQuest(
        () =>
          new Response(null, {
            status: 429,
            headers: { 'retry-after': 'Sun, 20 Dec 2026 12:02:30 GMT', date: 'Sun, 20 Dec 2026 12:00:00 GMT' },
          }),
      ).fetcher,
    ).catch((error: unknown) => error)
    expect((until as RetryLater).delayMs).toBe(150_000)
    await expect(claim(config, stlQuest(() => new Response('down', { status: 503 })).fetcher)).rejects.toThrow(
      'STL Quest answered 503 down',
    )
  })
})

describe('downloadModel', () => {
  it('fetches the model from STL Quest’s origin with the token', async () => {
    const { fetcher, calls } = stlQuest(() => new Response(model))
    const file = path.join(temp, 'model.stl')
    await downloadModel(config, job, file, fetcher)
    expect(await fs.readFile(file)).toEqual(model)
    expect(calls).toEqual([
      {
        url: 'https://prints.example.com/stlquest/api/v1/estimate-jobs/job%201/model',
        method: 'GET',
        authorization: 'Bearer stlq_slicer_token',
      },
    ])
  })

  it('never sends the token to a model address on another origin', async () => {
    const { fetcher, calls } = stlQuest(() => new Response(model))
    for (const url of ['https://elsewhere.example/model', '//elsewhere.example/model'])
      await expect(downloadModel(config, { ...job, model: { format: 'stl', url } }, path.join(temp, 'm'), fetcher)).rejects.toThrow(
        'another origin',
      )
    expect(calls).toEqual([])
  })

  it('refuses a model past the size limit, whether its length is declared or not', async () => {
    const small = { ...config, modelMaxBytes: 4 }
    const declared = stlQuest(() => new Response(model, { headers: { 'content-length': String(model.length) } }))
    await expect(downloadModel(small, job, path.join(temp, 'a'), declared.fetcher)).rejects.toMatchObject({ code: 'unsupported_model' })
    const streamed = stlQuest(() => new Response(new Blob([model]).stream()))
    await expect(downloadModel(small, job, path.join(temp, 'b'), streamed.fetcher)).rejects.toThrow('larger than 0 MiB')
  })
})

describe('report', () => {
  it('posts an estimate with the claim’s digest, and a failure with its code', async () => {
    const { fetcher, calls } = stlQuest(() => Response.json({}))
    expect(await report(config, job, { seconds: 2430, grams: 24.89, engineVersion: '2.5.4' }, fetcher)).toBe('stored')
    expect(await report({ ...config, engineVersion: '2.5.4' }, job, new EstimateFailure('timeout', 'x'.repeat(600)), fetcher)).toBe(
      'stored',
    )
    expect(calls).toEqual([
      {
        url: `${config.claimUrl}/job%201/result`,
        method: 'POST',
        authorization: 'Bearer stlq_slicer_token',
        body: { seconds: 2430, grams: 24.89, engineVersion: '2.5.4', presetDigest: 'digest-1' },
      },
      {
        url: `${config.claimUrl}/job%201/failure`,
        method: 'POST',
        authorization: 'Bearer stlq_slicer_token',
        body: { code: 'timeout', detail: 'x'.repeat(500), engineVersion: '2.5.4' },
      },
    ])
  })

  it('drops an answer STL Quest no longer wants', async () => {
    for (const status of [404, 409])
      expect(await report(config, job, { seconds: 1, grams: 1 }, stlQuest(() => new Response(null, { status })).fetcher)).toBe('stale')
  })
})

describe('estimate', () => {
  /**
   * A stand-in engine whose estimate comes from what it is given: seconds from the model's size and the inherited
   * layer height, grams from the profile's own wall loops. It refuses a profile that still runs a script, and needs
   * a minute to slice.
   */
  const engine: Slicer = async (scratch, modelFile, profiles, timeoutMs) => {
    if (path.dirname(modelFile) !== scratch) throw new EstimateFailure('engine_error', 'the model is outside the scratch folder')
    if ('post_process' in profiles.process) throw new EstimateFailure('invalid_preset', 'a script would run')
    if (timeoutMs < 60_000) throw new EstimateFailure('timeout', `the engine ran past ${timeoutMs / 1_000} s`)
    const size = (await fs.readFile(modelFile)).length
    return { seconds: size * 100 + Number(profiles.process.layer_height) * 1_000, grams: Number(profiles.process.wall_loops) }
  }

  it('slices the downloaded model with the resolved profiles, reports the estimate, and deletes the scratch folder', async () => {
    const { fetcher, calls } = stlQuest(serve)
    const log = vi.fn()
    expect(await estimate(config, job, presets, engine, { fetcher, log })).toEqual({ seconds: 1_300, grams: 3 })
    expect(calls.at(-1)).toMatchObject({
      url: `${config.claimUrl}/job%201/result`,
      body: { seconds: 1_300, grams: 3, engineVersion: 'unknown', presetDigest: 'digest-1' },
    })
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      'preset preset-1: left out post_process from its process profile',
      'estimate job 1: 1300 s, 3 g',
    ])
    expect(await fs.readdir(config.workDir)).toEqual([])
  })

  it('slices only in what is left of the claim, and reports a timeout when too little is left', async () => {
    const outcomes = async (deadlineMs: number) => {
      const { fetcher, calls } = stlQuest(serve)
      await estimate(config, { ...job, deadlineMs }, presets, engine, { fetcher })
      return calls.map(({ url, body }) => [url.split('/').at(-1), (body as { code?: string } | undefined)?.code].filter(Boolean).join(' '))
    }
    expect(await outcomes(Date.now() + 2 * 60_000)).toEqual(['model', 'result'])
    expect(await outcomes(Date.now() + 30_000)).toEqual(['model', 'failure timeout'])
    // A claim that ran out before the download is reported without fetching the model.
    expect(await outcomes(Date.now() - 1)).toEqual(['failure timeout'])
  })

  it('reports a timeout when the model is still downloading at the claim’s deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const { fetcher, calls } = stlQuest((call, signal) => {
        if (!call.url.endsWith('/model')) return serve(call)
        // A model that never finishes arriving: like fetch's, its stream errors when the download is aborted.
        const body = new ReadableStream({
          start: (controller) => {
            controller.enqueue(new Uint8Array(4))
            signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true })
          },
        })
        // The claim's deadline passes while the model arrives.
        vi.advanceTimersByTime(2 * 60_000)
        return new Response(body)
      })
      await estimate(config, { ...job, deadlineMs: Date.now() + 60_000 }, presets, engine, { fetcher })
      expect(calls.at(-1)).toMatchObject({ url: `${config.claimUrl}/job%201/failure`, body: { code: 'timeout' } })
      expect(await fs.readdir(config.workDir)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports another engine’s preset, an unsupported format, or an unusable profile without slicing or downloading', async () => {
    const claims: [Job, string][] = [
      [{ ...job, preset: { ...job.preset, engine: 'other' } }, 'invalid_preset'],
      [{ ...job, model: { ...job.model, format: 'step' } }, 'unsupported_model'],
      [{ ...job, preset: { ...job.preset, profiles: { ...job.preset.profiles, machine: 'text' } } }, 'invalid_preset'],
    ]
    for (const [refused, code] of claims) {
      const { fetcher, calls } = stlQuest(serve)
      await estimate(config, refused, presets, engine, { fetcher })
      expect(calls.map(({ url, body }) => [url.split('/').at(-1), (body as { code: string }).code])).toEqual([['failure', code]])
    }
    expect(await fs.readdir(config.workDir)).toEqual([])
  })

  it('reports what the engine could not do', async () => {
    const { fetcher, calls } = stlQuest(serve)
    await estimate(
      config,
      job,
      presets,
      async () => {
        throw new EstimateFailure('out_of_memory', 'too big')
      },
      { fetcher },
    )
    expect(calls.at(-1)).toMatchObject({ url: `${config.claimUrl}/job%201/failure`, body: { code: 'out_of_memory', detail: 'too big' } })
  })

  it('reports nothing when the worker stops mid-slice, so the claim is taken again', async () => {
    const stop = new AbortController()
    const { fetcher, calls } = stlQuest(serve)
    const slice: Slicer = async () => {
      stop.abort()
      throw new EstimateFailure('timeout', 'killed')
    }
    await expect(estimate(config, job, presets, slice, { fetcher, signal: stop.signal })).rejects.toThrow('stopped')
    expect(calls.map(({ url }) => url.split('/').at(-1))).toEqual(['model'])
    expect(await fs.readdir(config.workDir)).toEqual([])
  })

  it('throws, and still deletes the scratch folder, when STL Quest cannot be reached', async () => {
    const { fetcher } = stlQuest((call) => (call.url.endsWith('/model') ? new Response(model) : Promise.reject(new Error('offline'))))
    await expect(estimate(config, job, presets, async () => ({ seconds: 1, grams: 1 }), { fetcher })).rejects.toThrow('offline')
    expect(await fs.readdir(config.workDir)).toEqual([])
  })
})

describe('run', () => {
  it('estimates each claim straight after the last, and stops when asked while idle', async () => {
    const stop = new AbortController()
    let claims = 0
    const { fetcher, calls } = stlQuest((call) => {
      if (!call.url.endsWith('/estimate-jobs')) return serve(call)
      claims += 1
      if (claims <= 2)
        return Response.json(
          { ...job, id: `job-${claims}`, model: { format: 'stl', url: `/stlquest/api/v1/estimate-jobs/job-${claims}/model` } },
          { status: 201 },
        )
      stop.abort()
      return new Response(null, { status: 204 })
    })
    const log = vi.fn()
    await run(config, stop.signal, { log, fetcher, slice: async () => ({ seconds: 60, grams: 1 }) })
    expect(calls.map(({ url }) => url.replace(config.claimUrl, '') || 'claim')).toEqual([
      'claim',
      '/job-1/model',
      '/job-1/result',
      'claim',
      '/job-2/model',
      '/job-2/result',
      'claim',
    ])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('slicer worker started'))
  })

  it('backs off when STL Quest cannot be reached, and stops during the wait', async () => {
    const stop = new AbortController()
    const log = vi.fn((line: string) => {
      if (line.startsWith('estimating failed')) stop.abort()
    })
    await run(config, stop.signal, { log, fetcher: stlQuest(() => Promise.reject(new Error('offline'))).fetcher })
    expect(log).toHaveBeenLastCalledWith('estimating failed, retrying in 30s: offline')
  })
})
