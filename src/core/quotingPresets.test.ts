import { describe, expect, it } from 'vitest'
import { canonicalProfile, quotingPresetDigest, quotingPresetFor, type QuotingPreset } from './quotingPresets'

const profiles = { machine: '{"a":1}', process: '{"b":2}', filament: '{"c":3}' }
const preset = (id: string, extra: Partial<QuotingPreset> = {}): QuotingPreset => ({
  id,
  name: id,
  engine: 'orcaslicer',
  profiles,
  digest: id,
  ...extra,
})

describe('canonicalProfile', () => {
  it('sorts keys at every depth and drops whitespace, so a re-export reads the same', () => {
    expect(canonicalProfile('{ "b": [ { "z": 1, "y": 2 } ], "a": "x" }')).toBe('{"a":"x","b":[{"y":2,"z":1}]}')
  })

  it('refuses anything but a JSON object', () => {
    expect([canonicalProfile('[1]'), canonicalProfile('"text"'), canonicalProfile('null'), canonicalProfile('{oops')]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})

describe('quotingPresetDigest', () => {
  it('is the hex SHA-256 of the engine and profiles, and changes with any profile', async () => {
    const digest = await quotingPresetDigest({ engine: 'orcaslicer', profiles })

    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    expect(await quotingPresetDigest({ engine: 'orcaslicer', profiles: { ...profiles } })).toBe(digest)
    expect(await quotingPresetDigest({ engine: 'orcaslicer', profiles: { ...profiles, filament: '{"c":4}' } })).not.toBe(digest)
  })
})

describe('quotingPresetFor', () => {
  const presets = [preset('any'), preset('mk4', { printerId: 'mk4' }), preset('old-x1', { printerId: 'x1', archived: true })]

  it('picks the active preset bound to the request’s printer first', () => {
    expect(quotingPresetFor({ printerId: 'mk4' }, presets)?.id).toBe('mk4')
  })

  it('falls back to the first active preset bound to no printer', () => {
    expect([quotingPresetFor({}, presets)?.id, quotingPresetFor({ printerId: 'x1' }, presets)?.id]).toEqual(['any', 'any'])
  })

  it('never picks a preset bound to another printer', () => {
    expect(quotingPresetFor({}, [preset('mk4', { printerId: 'mk4' })])).toBeUndefined()
  })
})
