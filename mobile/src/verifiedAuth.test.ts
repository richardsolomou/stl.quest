import { describe, expect, it } from 'vitest'
import { readVerifiedReturn, supportsVerifiedAuth, verifiedReturnUrl } from './verifiedAuth'

const ATTEMPT = 'a'.repeat(32)
const CODE = 'k'.repeat(43)
const APP = 'https://stl.quest/'

describe('which shells run the verified provider sign-in', () => {
  it.each([
    [{ platform: 'ios', version: '17.4', appAttest: true, authTab: false }, true],
    [{ platform: 'ios', version: '18.0.1', appAttest: true, authTab: false }, true],
    [{ platform: 'ios', version: '26', appAttest: true, authTab: false }, true],
    // Before 17.4 an authentication session answers only on a custom scheme, which any app could claim.
    [{ platform: 'ios', version: '17.3.1', appAttest: true, authTab: false }, false],
    [{ platform: 'ios', version: '16.7', appAttest: true, authTab: false }, false],
    // The simulator, and devices without the Secure Enclave, have no App Attest.
    [{ platform: 'ios', version: '18.0', appAttest: false, authTab: true }, false],
    [{ platform: 'android', version: 35, appAttest: false, authTab: true }, true],
    // Without Auth Tab, only a Custom Tab could return, and another app may claim its https link.
    [{ platform: 'android', version: 35, appAttest: true, authTab: false }, false],
    [{ platform: 'web', version: '1', appAttest: true, authTab: true }, false],
  ])('%o: %s', (device, supported) => {
    expect(supportsVerifiedAuth(device)).toBe(supported)
  })
})

describe('reading the verified return', () => {
  const returned = (query: Record<string, string>, page = verifiedReturnUrl(APP).href) => `${page}?${new URLSearchParams(query)}`

  it('takes the completion code of the attempt it started', () => {
    expect(readVerifiedReturn(returned({ attempt: ATTEMPT, code: CODE }), ATTEMPT, APP)).toEqual({ kind: 'code', code: CODE })
  })

  it('returns under the base path the app is served from', () => {
    const app = 'https://example.test/quest/'
    expect(verifiedReturnUrl(app).href).toBe('https://example.test/quest/native-auth/return')
    expect(readVerifiedReturn(returned({ attempt: ATTEMPT, code: CODE }, verifiedReturnUrl(app).href), ATTEMPT, app)).toEqual({
      kind: 'code',
      code: CODE,
    })
  })

  it('reports the refusal the server sent back, or a generic one for a code it does not know', () => {
    expect(readVerifiedReturn(returned({ attempt: ATTEMPT, error: 'access_denied' }), ATTEMPT, APP)).toEqual({
      kind: 'refused',
      error: 'access_denied',
    })
    expect(readVerifiedReturn(returned({ attempt: ATTEMPT, error: 'No <b>' }), ATTEMPT, APP)).toEqual({
      kind: 'refused',
      error: 'authentication_failed',
    })
  })

  it.each([
    ['another attempt', returned({ attempt: 'b'.repeat(32), code: CODE })],
    ['no attempt', returned({ code: CODE })],
    ['no code', returned({ attempt: ATTEMPT })],
    ['a code too short to be one the server issued', returned({ attempt: ATTEMPT, code: 'short' })],
    ['another host', returned({ attempt: ATTEMPT, code: CODE }, 'https://stl.quest.evil.example/native-auth/return')],
    ['plain http', returned({ attempt: ATTEMPT, code: CODE }, 'http://stl.quest/native-auth/return')],
    ['another page', returned({ attempt: ATTEMPT, code: CODE }, 'https://stl.quest/native-auth/return/')],
    ['the retired custom scheme', `stlquest://native-auth?attempt=${ATTEMPT}&code=${CODE}`],
    ['nothing readable', 'not a url'],
  ])('refuses a return on %s', (_, url) => {
    expect(readVerifiedReturn(url, ATTEMPT, APP)).toEqual({ kind: 'refused', error: 'authentication_failed' })
  })
})
