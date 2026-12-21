import { describe, expect, it } from 'vitest'
import type { QuotingPreset } from './quotingPresets'
import type { RecordedPrint } from './estimateCalibration'
import {
  estimateModelPath,
  MAX_ESTIMATE_ATTEMPTS,
  nextEstimateClaim,
  presetEstimateReports,
  requestSlicerEstimate,
  WORKER_SEEN_WINDOW_MS,
  workerConnected,
  type EstimateCandidate,
  type EstimateJob,
} from './slicerEstimates'
import type { PrintType } from './types'

const now = 1_000_000
const preset: QuotingPreset = {
  id: 'pla',
  name: 'PLA',
  engine: 'orcaslicer',
  profiles: { machine: '{}', process: '{}', filament: '{}' },
  digest: 'd1',
}
const printTypes = new Map<string, PrintType>([
  ['mk4', 'filament'],
  ['sla', 'resin'],
])
const job = (extra: Partial<EstimateJob> = {}): EstimateJob => ({
  id: 'claim',
  requestId: 'r1',
  presetId: 'pla',
  presetDigest: 'd1',
  modelPath: 'r1/model.stl',
  modelRevision: 0,
  status: 'done',
  attempts: 1,
  claimedAt: now - 1000,
  leaseExpiresAt: now + 1000,
  ...extra,
})
const candidate = (extra: Partial<EstimateCandidate> = {}): EstimateCandidate => ({
  requestId: 'r1',
  filePath: 'r1/model.stl',
  modelRevision: 0,
  ...extra,
})
const claimOf = (candidates: EstimateCandidate[], presets = [preset]) => nextEstimateClaim(candidates, presets, printTypes, now)

describe('estimateModelPath', () => {
  it('slices an STL or OBJ as uploaded and a CAD model from its tessellated STL', () => {
    expect([
      estimateModelPath({ filePath: 'a/model.STL' }),
      estimateModelPath({ filePath: 'a/model.obj' }),
      estimateModelPath({ filePath: 'a/part.step', meshPath: 'meshes/part.stl' }),
    ]).toEqual(['a/model.STL', 'a/model.obj', 'meshes/part.stl'])
  })

  it('slices no mesh tessellated from another CAD model than the one the request has', () => {
    expect(estimateModelPath({ filePath: 'a/second.step', meshPath: 'meshes/first.stl' })).toBeUndefined()
  })

  it('leaves out 3MF, a CAD model not tessellated yet, and a request without a model', () => {
    expect([estimateModelPath({ filePath: 'a/model.3mf' }), estimateModelPath({ filePath: 'a/part.stp' }), estimateModelPath({})]).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })
})

describe('nextEstimateClaim', () => {
  it('claims a request without an estimate with its preset, model, and digest', () => {
    expect(claimOf([candidate()])).toEqual({
      claim: { requestId: 'r1', presetId: 'pla', presetDigest: 'd1', modelPath: 'r1/model.stl', modelRevision: 0, attempts: 1 },
      abandoned: [],
    })
  })

  it('skips resin prints, by their printer or the type they asked for, and estimates an unknown type', () => {
    const candidates = [
      candidate({ requestId: 'on-sla', printerId: 'sla' }),
      candidate({ requestId: 'asked-resin', requestedPrintType: 'resin' }),
      candidate({ requestId: 'unknown' }),
    ]

    expect(claimOf(candidates).claim?.requestId).toBe('unknown')
  })

  it('skips a request without a sliceable model or a preset', () => {
    expect(claimOf([candidate({ filePath: 'r1/model.3mf' })]).claim).toBeUndefined()
    expect(claimOf([candidate()], [{ ...preset, archived: true }]).claim).toBeUndefined()
  })

  it('skips a current estimate that is done, failed, or held by a live claim', () => {
    const candidates = [
      candidate({ requestId: 'done', job: job() }),
      candidate({ requestId: 'failed', job: job({ status: 'failed', failureCode: 'timeout' }) }),
      candidate({ requestId: 'held', job: job({ status: 'claimed' }) }),
    ]

    expect(claimOf(candidates).claim).toBeUndefined()
  })

  it('claims again, from the first attempt, once the preset’s profiles or the model change', () => {
    expect(claimOf([candidate({ job: job({ presetDigest: 'd0', attempts: 2 }) })]).claim?.attempts).toBe(1)
    expect(claimOf([candidate({ filePath: 'r1/new.stl', job: job() })]).claim?.modelPath).toBe('r1/new.stl')
  })

  it('claims again once the request has another model at the same path, stamping its revision', () => {
    expect(claimOf([candidate({ modelRevision: 2, job: job({ modelRevision: 1 }) })]).claim).toMatchObject({
      modelRevision: 2,
      attempts: 1,
    })
  })

  it('claims a request whose claim ran out, counting the attempt', () => {
    const expired = job({ status: 'claimed', attempts: 1, leaseExpiresAt: now })

    expect(claimOf([candidate({ job: expired })]).claim?.attempts).toBe(2)
  })

  it('gives up a request whose claims ran out too often and goes on to the next', () => {
    const exhausted = job({ id: 'stuck', status: 'claimed', attempts: MAX_ESTIMATE_ATTEMPTS, leaseExpiresAt: now - 1 })

    expect(claimOf([candidate({ job: exhausted }), candidate({ requestId: 'r2', filePath: 'r2/model.stl' })])).toEqual({
      claim: { requestId: 'r2', presetId: 'pla', presetDigest: 'd1', modelPath: 'r2/model.stl', modelRevision: 0, attempts: 1 },
      abandoned: ['stuck'],
    })
  })
})

describe('workerConnected', () => {
  it('counts a worker as connected through a whole slice after its last call, and never before its first', () => {
    expect([
      workerConnected(now - WORKER_SEEN_WINDOW_MS, now),
      workerConnected(now - WORKER_SEEN_WINDOW_MS - 1, now),
      workerConnected(undefined, now),
    ]).toEqual([true, false, false])
    expect(WORKER_SEEN_WINDOW_MS).toBe(11 * 60_000)
  })
})

describe('requestSlicerEstimate', () => {
  const shown = (row?: EstimateJob, extra: Partial<EstimateCandidate> & { archived?: boolean } = {}, presets = [preset]) =>
    requestSlicerEstimate({ filePath: 'r1/model.stl', modelRevision: 0, ...extra }, row, presets, printTypes, now)

  it('shows the estimate made for the model and preset the request has now', () => {
    expect(shown(job({ seconds: 600, grams: 5, engineVersion: '2.5.4', completedAt: now }))).toEqual({
      presetId: 'pla',
      status: 'done',
      seconds: 600,
      grams: 5,
      engineVersion: '2.5.4',
      completedAt: now,
    })
    expect(shown(job({ status: 'failed', failureCode: 'timeout' }))).toEqual({ presetId: 'pla', status: 'failed', failureCode: 'timeout' })
  })

  it('waits for a worker while there is no current estimate, and shows a live claim as slicing', () => {
    expect([
      shown(undefined),
      shown(job({ presetDigest: 'old', seconds: 600, grams: 5 })),
      shown(job({ modelPath: 'r1/old.stl', seconds: 600, grams: 5 })),
      shown(job({ modelRevision: 1, seconds: 600, grams: 5 }), { modelRevision: 2 }),
      shown(job({ status: 'claimed' })),
      shown(job({ status: 'claimed', leaseExpiresAt: now })),
    ]).toEqual([
      { presetId: 'pla', status: 'waiting' },
      { presetId: 'pla', status: 'waiting' },
      { presetId: 'pla', status: 'waiting' },
      { presetId: 'pla', status: 'waiting' },
      { presetId: 'pla', status: 'slicing' },
      { presetId: 'pla', status: 'waiting' },
    ])
  })

  it('shows nothing for a request no preset estimates, and only a finished estimate for an archived one', () => {
    expect([
      shown(undefined, {}, []),
      shown(undefined, { printerId: 'sla' }),
      shown(undefined, { filePath: 'r1/model.3mf' }),
      shown(undefined, { archived: true }),
      shown(job({ status: 'claimed' }), { archived: true }),
    ]).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(shown(job({ seconds: 60, grams: 1 }), { archived: true })).toMatchObject({ status: 'done' })
  })
})

describe('presetEstimateReports', () => {
  const recorded = (requestId: string, amount: number, minutes: number, extra: Partial<RecordedPrint> = {}): RecordedPrint => ({
    requestId,
    modelRevision: 0,
    modelRevisionVerified: true,
    printType: 'filament',
    amount,
    minutes,
    ...extra,
  })
  const geometry = (prints: RecordedPrint[]) => prints.map(() => ({}))

  it('measures each preset’s current estimates against the recorded prints of the same requests', () => {
    const [report] = presetEstimateReports(
      [preset],
      [
        { presetId: 'pla', presetDigest: 'd1', status: 'done', count: 3 },
        { presetId: 'pla', presetDigest: 'd1', status: 'failed', failureCode: 'timeout', count: 1 },
        { presetId: 'pla', presetDigest: 'd1', status: 'failed', failureCode: 'abandoned', count: 2 },
        { presetId: 'pla', presetDigest: 'd1', status: 'claimed', count: 1 },
      ],
      [
        job({ requestId: 'r1', seconds: 3600, grams: 20 }),
        job({ requestId: 'r2', seconds: 1200, grams: 11 }),
        job({ requestId: 'r3', seconds: 600, grams: 4 }),
      ],
      // r1 was printed twice; r3 has only a resin plate, which says nothing of a filament estimate.
      [recorded('r1', 25, 50), recorded('r1', 20, 60), recorded('r2', 10, 20), recorded('r3', 5, 10, { printType: 'resin' })],
      geometry,
    )

    expect(report.estimated).toBe(3)
    expect(report.failed).toEqual({ timeout: 1, abandoned: 2 })
    expect(report.accuracy.geometry).toEqual({ prints: 3 })
    expect(report.accuracy.slicer.prints).toBe(3)
    // Time errors 0.2, 0, 0; material errors 0.2, 0, 0.1.
    expect(report.accuracy.slicer.minutes?.median).toBeCloseTo(0)
    expect(report.accuracy.slicer.minutes?.p90).toBeCloseTo(0.16)
    expect(report.accuracy.slicer.material?.median).toBeCloseTo(0.1)
    expect(report.accuracy.slicer.material?.p90).toBeCloseTo(0.18)
  })

  it('compares a print only with an estimate of the model revision it printed', () => {
    const [report] = presetEstimateReports(
      [preset],
      [{ presetId: 'pla', presetDigest: 'd1', status: 'done', count: 2 }],
      [
        job({ requestId: 'r1', modelRevision: 2, seconds: 60, grams: 1 }),
        job({ requestId: 'r2', modelRevision: 1, seconds: 60, grams: 1 }),
      ],
      [recorded('r1', 1, 1, { modelRevision: 1 }), recorded('r2', 2, 2, { modelRevision: 1 })],
      geometry,
    )

    expect(report.accuracy).toEqual({
      slicer: { prints: 1, minutes: { median: 0.5, p90: 0.5 }, material: { median: 0.5, p90: 0.5 } },
      geometry: { prints: 1 },
    })
  })

  it('compares no print whose plate predates a verified revision, even beside an estimate of that revision', () => {
    const [report] = presetEstimateReports(
      [preset],
      [{ presetId: 'pla', presetDigest: 'd1', status: 'done', count: 2 }],
      [job({ requestId: 'r1', seconds: 60, grams: 1 }), job({ requestId: 'r2', seconds: 60, grams: 1 })],
      [recorded('r1', 1, 1, { modelRevisionVerified: false }), recorded('r2', 2, 2)],
      geometry,
    )

    expect(report.accuracy).toEqual({
      slicer: { prints: 1, minutes: { median: 0.5, p90: 0.5 }, material: { median: 0.5, p90: 0.5 } },
      geometry: { prints: 1 },
    })
  })

  it('leaves out estimates of other presets, earlier profiles, and failures', () => {
    const other: QuotingPreset = { ...preset, id: 'petg', digest: 'p1' }
    const reports = presetEstimateReports(
      [preset, other],
      [
        { presetId: 'pla', presetDigest: 'd0', status: 'done', count: 4 },
        { presetId: 'petg', presetDigest: 'p1', status: 'done', count: 1 },
      ],
      [
        job({ requestId: 'r1', presetDigest: 'd0', seconds: 60, grams: 1 }),
        job({ requestId: 'r2', presetId: 'petg', presetDigest: 'p1', seconds: 60, grams: 1 }),
        job({ requestId: 'r3', status: 'failed', failureCode: 'timeout' }),
      ],
      [recorded('r1', 1, 1), recorded('r2', 2, 2), recorded('r3', 3, 3)],
      geometry,
    )

    expect(reports).toEqual([
      {
        presetId: 'pla',
        estimated: 0,
        failed: {},
        accuracy: { slicer: { prints: 0 }, geometry: { prints: 0 } },
        paired: { minutes: { prints: 0 }, material: { prints: 0 } },
      },
      {
        presetId: 'petg',
        estimated: 1,
        failed: {},
        accuracy: {
          slicer: { prints: 1, minutes: { median: 0.5, p90: 0.5 }, material: { median: 0.5, p90: 0.5 } },
          geometry: { prints: 1 },
        },
        paired: { minutes: { prints: 0 }, material: { prints: 0 } },
      },
    ])
  })

  it('pairs both estimates’ medians over the prints the geometry estimate measured, and no others', () => {
    const [report] = presetEstimateReports(
      [preset],
      [{ presetId: 'pla', presetDigest: 'd1', status: 'done', count: 3 }],
      [
        job({ requestId: 'r1', seconds: 3000, grams: 15 }),
        job({ requestId: 'r2', seconds: 1200, grams: 10 }),
        job({ requestId: 'r3', seconds: 600, grams: 5 }),
      ],
      [recorded('r1', 10, 100), recorded('r2', 10, 20), recorded('r3', 5, 10)],
      // Geometry has a time for the first print only, and filament for the first two.
      (prints) => prints.map((_print, index) => (index === 0 ? { minutes: 0.1, material: 0.2 } : index === 1 ? { material: 0.3 } : {})),
    )

    // On its own the slicer is exact on two of the three times, but the one print geometry timed is half off.
    expect(report.accuracy.slicer.minutes?.median).toBe(0)
    expect(report.accuracy.geometry).toEqual({
      prints: 3,
      minutes: { median: 0.1, p90: 0.1 },
      material: { median: expect.closeTo(0.25, 9), p90: expect.closeTo(0.29, 9) },
    })
    expect(report.paired).toEqual({
      minutes: { prints: 1, slicer: 0.5, geometry: 0.1 },
      material: { prints: 2, slicer: 0.25, geometry: expect.closeTo(0.25, 9) },
    })
  })
})
