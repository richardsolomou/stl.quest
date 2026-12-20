// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  base64url,
  isNativeAuthExchange,
  nativeAuthConsumeScript,
  nativeAuthExchangeScript,
  nativeAuthLanding,
  parseAuthSessionMessage,
  parsePendingNativeAuth,
  pendingNativeAuth,
  type AuthSessionRequest,
} from './nativeAuth'

const request: AuthSessionRequest = { action: 'sign-in', provider: 'google', next: '/invite/abc', requestSignUp: true }
const sha256 = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
const randomBytes = (count: number) => crypto.getRandomValues(new Uint8Array(count))
/** Base64url as the server's `digest('base64url')` writes it. */
const reference = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
const pending = () => pendingNativeAuth(request, randomBytes, sha256, 1_000)

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('the page asking for a provider', () => {
  it('reads the message the page posts', () => {
    expect(parseAuthSessionMessage(JSON.stringify({ type: 'auth-session', ...request }))).toEqual(request)
  })

  it.each([
    ['another message', { type: 'share', ...request }],
    ['an unknown provider', { type: 'auth-session', ...request, provider: 'github' }],
    ['an unknown action', { type: 'auth-session', ...request, action: 'sign-up' }],
    ['a destination on another site', { type: 'auth-session', ...request, next: '//evil.example/' }],
    ['no sign-up choice', { type: 'auth-session', action: 'link', provider: 'oidc', next: '/account' }],
  ])('ignores %s', (_, message) => {
    expect(parseAuthSessionMessage(JSON.stringify(message))).toBeNull()
  })

  it('ignores a message that is not JSON', () => {
    expect(parseAuthSessionMessage('auth-session')).toBeNull()
  })
})

describe('the PKCE pair', () => {
  it.each([0, 1, 2, 3, 31, 32, 33])('encodes %i bytes as base64url', (length) => {
    const bytes = randomBytes(length)
    expect(base64url(bytes)).toBe(reference(bytes))
  })

  it('makes a verifier the server hashes to the challenge it holds the answer under', async () => {
    const started = await pending()
    expect(started.verifier).toMatch(/^[\w-]{43}$/)
    expect(started.challenge).toBe(reference(await sha256(started.verifier)))
    expect(started.expiresAt).toBe(1_000 + 15 * 60 * 1000)
  })
})

describe('the sign-in kept in SecureStore', () => {
  it('comes back as it was stored, before and after its answer', async () => {
    const started = await pending()
    const answered = {
      ...started,
      answer: { id: 'i'.repeat(32), token: 't'.repeat(43), code: 'k'.repeat(43), verifier: started.verifier, next: started.next },
    }
    expect([parsePendingNativeAuth(JSON.stringify(started), 2_000), parsePendingNativeAuth(JSON.stringify(answered), 2_000)]).toEqual([
      started,
      answered,
    ])
  })

  it('is gone once it lapses', async () => {
    const started = await pending()
    expect(parsePendingNativeAuth(JSON.stringify(started), started.expiresAt)).toBeNull()
  })

  it.each<[string, (stored: Record<string, unknown>) => unknown]>([
    ['a verifier that is not PKCE', (stored) => ({ ...stored, verifier: 'short' })],
    ['an unknown provider', (stored) => ({ ...stored, provider: 'github' })],
    ['an answer without a token', (stored) => ({ ...stored, answer: { id: 'i'.repeat(32), code: 'k'.repeat(43) } })],
    ['an answer without its completion code', (stored) => ({ ...stored, answer: { id: 'i'.repeat(32), token: 't'.repeat(43) } })],
    ['an answer that is not an object', (stored) => ({ ...stored, answer: 'yes' })],
  ])('is refused with %s', async (_, tamper) => {
    expect(parsePendingNativeAuth(JSON.stringify(tamper({ ...(await pending()) })), 2_000)).toBeNull()
  })

  it.each([null, '', 'not json'])('is refused when SecureStore holds %o', (value) => {
    expect(parsePendingNativeAuth(value)).toBeNull()
  })
})

describe('collecting the answer in the web view', () => {
  const answer = { id: 'i'.repeat(32), token: 't'.repeat(43), code: 'k'.repeat(43), verifier: 'v'.repeat(43), next: '/plan' }

  it('posts the answer as a top-level form under the base path', () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined)

    window.eval(nativeAuthExchangeScript(answer, 'https://print.example/stlquest/'))

    const form = document.querySelector('form')!
    expect([
      form.method.toLowerCase(),
      new URL(form.action).pathname,
      Object.fromEntries(new FormData(form)),
      submit.mock.calls.length,
    ]).toEqual([
      'post',
      '/stlquest/api/auth/native-auth-token/exchange',
      { id: answer.id, token: answer.token, code: answer.code, verifier: answer.verifier, navigation: '1' },
      1,
    ])
  })

  it.each([
    [`https://stl.quest/plan?__native_auth=${'i'.repeat(32)}`, 'collected'],
    [`https://stl.quest/sign-in?__native_auth_error=${'i'.repeat(32)}`, 'refused'],
    [`https://stl.quest/sign-in?__native_auth_error=${'o'.repeat(32)}`, 'collected'],
    // A page that redirects, such as an invite the sign-up already joined, drops the outcome from the address.
    ['https://stl.quest/', 'collected'],
  ])('reads where %s landed', (url, landing) => {
    expect(nativeAuthLanding(url, answer)).toBe(landing)
  })

  it.each([
    ['https://print.example/stlquest/api/auth/native-auth-token/exchange', true],
    ['https://print.example/stlquest/api/auth/native-auth-token/consume', false],
    ['https://print.example/stlquest/', false],
  ])('knows whether %s is the exchange endpoint itself', (url, exchange) => {
    expect(isNativeAuthExchange(url, 'https://print.example/stlquest/')).toBe(exchange)
  })

  it('spends the answer, then reloads without the outcome in the address', async () => {
    const fetch = vi.fn<typeof window.fetch>().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch', fetch)
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => undefined)
    window.history.replaceState(null, '', `/plan?tab=1&__native_auth=${answer.id}`)

    window.eval(nativeAuthConsumeScript(answer, 'https://print.example/stlquest/'))
    await vi.waitFor(() => expect(replace).toHaveBeenCalled())

    const [path, init] = fetch.mock.calls[0]!
    expect([path, init?.method, JSON.parse(init?.body as string)]).toEqual([
      '/stlquest/api/auth/native-auth-token/consume',
      'POST',
      { id: answer.id, token: answer.token, code: answer.code, verifier: answer.verifier },
    ])
    expect(new URL(replace.mock.calls[0]![0] as string).search).toBe('?tab=1')
    vi.unstubAllGlobals()
  })
})
