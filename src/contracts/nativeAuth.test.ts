import { describe, expect, it } from 'vitest'
import { nativeAuthCallback } from './nativeAuth'

const request = { action: 'sign-in' as const, challenge: 'c'.repeat(43), next: '/plan?view=week', provider: 'google' }
const handed = (url: string) => ({ address: url.split('?')[0], query: Object.fromEntries(new URL(url).searchParams) })

describe('handing a native sign-in back to the shell', () => {
  it('gives the shell the answer with the request it made', () => {
    expect(handed(nativeAuthCallback(request, { id: 'answer-id', token: 'answer-token' }))).toEqual({
      address: 'stlquest://native-auth',
      query: { ...request, id: 'answer-id', token: 'answer-token' },
    })
  })

  it("passes the provider's refusal on as its code", () => {
    expect(handed(nativeAuthCallback(request, { error: 'signup_disabled' })).query).toEqual({ ...request, error: 'signup_disabled' })
  })

  it.each([undefined, '', 'Sign up is closed', 'x'.repeat(101), '<script>'])('passes %o on as a generic failure', (error) => {
    expect(handed(nativeAuthCallback(request, { error })).query.error).toBe('authentication_failed')
  })
})
