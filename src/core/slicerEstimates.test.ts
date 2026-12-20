import { describe, expect, it } from 'vitest'
import type { QuotingPreset } from './quotingPresets'
import { estimateModelPath, MAX_ESTIMATE_ATTEMPTS, nextEstimateClaim, type EstimateCandidate, type EstimateJob } from './slicerEstimates'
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
  status: 'done',
  attempts: 1,
  claimedAt: now - 1000,
  leaseExpiresAt: now + 1000,
  ...extra,
})
const candidate = (extra: Partial<EstimateCandidate> = {}): EstimateCandidate => ({
  requestId: 'r1',
  filePath: 'r1/model.stl',
  ...extra,
})
const claimOf = (candidates: EstimateCandidate[], presets = [preset]) => nextEstimateClaim(candidates, presets, printTypes, now)

describe('estimateModelPath', () => {
  it('slices an STL or OBJ as uploaded and a CAD model from its tessellated STL', () => {
    expect([
      estimateModelPath({ filePath: 'a/model.STL' }),
      estimateModelPath({ filePath: 'a/model.obj' }),
      estimateModelPath({ filePath: 'a/part.step', meshPath: 'a/part.mesh.stl' }),
    ]).toEqual(['a/model.STL', 'a/model.obj', 'a/part.mesh.stl'])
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
      claim: { requestId: 'r1', presetId: 'pla', presetDigest: 'd1', modelPath: 'r1/model.stl', attempts: 1 },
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

  it('claims a request whose claim ran out, counting the attempt', () => {
    const expired = job({ status: 'claimed', attempts: 1, leaseExpiresAt: now })

    expect(claimOf([candidate({ job: expired })]).claim?.attempts).toBe(2)
  })

  it('gives up a request whose claims ran out too often and goes on to the next', () => {
    const exhausted = job({ id: 'stuck', status: 'claimed', attempts: MAX_ESTIMATE_ATTEMPTS, leaseExpiresAt: now - 1 })

    expect(claimOf([candidate({ job: exhausted }), candidate({ requestId: 'r2', filePath: 'r2/model.stl' })])).toEqual({
      claim: { requestId: 'r2', presetId: 'pla', presetDigest: 'd1', modelPath: 'r2/model.stl', attempts: 1 },
      abandoned: ['stuck'],
    })
  })
})
