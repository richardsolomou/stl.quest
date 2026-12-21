import { describe, expect, it } from 'vitest'
import {
  canonicalProfile,
  MAX_QUOTING_PROFILE_BYTES,
  quotingPresetDigest,
  quotingPresetFor,
  quotingPresetShadowedBy,
  quotingProfileName,
  readQuotingProfile,
  type QuotingPreset,
} from './quotingPresets'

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

describe('quotingPresetShadowedBy', () => {
  it('names the earlier active preset a request would use instead', () => {
    const presets = [
      preset('old', { archived: true }),
      preset('first'),
      preset('second'),
      preset('mk4', { printerId: 'mk4' }),
      preset('mk4-later', { printerId: 'mk4' }),
    ]

    expect(presets.map((item) => quotingPresetShadowedBy(item, presets)?.id)).toEqual([undefined, undefined, 'first', undefined, 'mk4'])
  })
})

describe('readQuotingProfile', () => {
  it('reads an exported profile as canonical JSON and names it by its own name', () => {
    const read = readQuotingProfile('{ "name": " Bambu PLA Basic ", "inherits": "x" }')

    expect(read).toEqual({ profile: '{"inherits":"x","name":" Bambu PLA Basic "}' })
    expect(quotingProfileName('profile' in read ? read.profile : '')).toBe('Bambu PLA Basic')
    expect([quotingProfileName('{"name":3}'), quotingProfileName('{oops')]).toEqual([undefined, undefined])
  })

  it('refuses a file that is not a profile, or one past the size a preset keeps', () => {
    expect(readQuotingProfile('[1]')).toEqual({ problem: 'unreadable' })
    expect(readQuotingProfile(JSON.stringify({ name: 'x'.repeat(MAX_QUOTING_PROFILE_BYTES) }))).toEqual({ problem: 'tooLarge' })
  })
})
