import { describe, expect, it } from 'vitest'
import { nativeAuthErrorCode, nativeAuthKeyClientData, nativeAuthStartClientData, type NativeAuthStart } from './nativeAuth'

const start: NativeAuthStart = {
  platform: 'ios',
  origin: 'https://stl.quest',
  nonce: 'n'.repeat(43),
  action: 'sign-in',
  provider: 'google',
  next: '/plan?view=week',
  requestSignUp: false,
  challenge: 'c'.repeat(43),
}

describe('the text a native sign-in start proves', () => {
  it('covers every field of the start, in a fixed order the shell and the server share', () => {
    expect(JSON.parse(nativeAuthStartClientData(start))).toEqual([
      'stlquest-native-auth-start',
      1,
      'ios',
      'https://stl.quest',
      'n'.repeat(43),
      'sign-in',
      'google',
      '/plan?view=week',
      false,
      'c'.repeat(43),
    ])
  })

  it.each<[string, Partial<NativeAuthStart>]>([
    ['another platform', { platform: 'android' }],
    ['another site', { origin: 'https://evil.example' }],
    ['another nonce', { nonce: 'm'.repeat(43) }],
    ['another action', { action: 'link' }],
    ['another provider', { provider: 'apple' }],
    ['another destination', { next: '/account' }],
    ['a sign-up', { requestSignUp: true }],
    ['another challenge', { challenge: 'd'.repeat(43) }],
  ])('changes with %s, so a proof fits one start only', (_, change) => {
    expect(nativeAuthStartClientData({ ...start, ...change })).not.toBe(nativeAuthStartClientData(start))
  })

  it('keeps a field from bleeding into the next, since each is its own JSON value', () => {
    expect(nativeAuthStartClientData({ ...start, provider: 'google","/x' })).not.toBe(
      nativeAuthStartClientData({ ...start, provider: 'google', next: '/x' }),
    )
  })

  it('proves a new key for this site and nonce only', () => {
    const key = { origin: 'https://stl.quest', nonce: 'n'.repeat(43), keyId: 'k'.repeat(44) }
    expect(JSON.parse(nativeAuthKeyClientData(key))).toEqual([
      'stlquest-native-auth-key',
      1,
      'https://stl.quest',
      'n'.repeat(43),
      'k'.repeat(44),
    ])
    expect(nativeAuthKeyClientData({ ...key, origin: 'https://evil.example' })).not.toBe(nativeAuthKeyClientData(key))
  })
})

describe("a provider's refusal", () => {
  it('passes a short code on as it is', () => {
    expect(nativeAuthErrorCode('signup_disabled')).toBe('signup_disabled')
  })

  it.each([undefined, '', 'Sign up is closed', 'x'.repeat(101), '<script>'])('passes %o on as a generic failure', (error) => {
    expect(nativeAuthErrorCode(error)).toBe('authentication_failed')
  })
})
