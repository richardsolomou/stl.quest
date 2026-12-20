import { afterEach, describe, expect, it, vi } from 'vitest'
import { PUBLIC_FORM_TOKEN_TTL_MS, PUBLIC_UPLOAD_LIMITS } from '../core/requestForm'
import {
  clientAddress,
  publicFormLimiter,
  publicUploadLimiter,
  signPublicFormToken,
  verifyPublicFormToken,
  PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE,
  PUBLIC_QUOTES_PER_WORKSPACE_PER_MINUTE,
  TURNSTILE_VERIFY_URL,
  turnstileVerifier,
} from './publicRequestForm'

function clock(start = 0) {
  let now = start
  return { now: () => now, advance: (ms: number) => void (now += ms) }
}

function take(limit: ReturnType<typeof publicFormLimiter>, times: number, workspaceId: string, client: (index: number) => string) {
  return Array.from({ length: times }, (_, index) => limit(workspaceId, client(index)))
}

describe('public form rate limits', () => {
  it('stops one visitor after its share of quotes a minute and says when to try again', () => {
    const time = clock(15_000)
    const limit = publicFormLimiter(time.now)

    const answers = take(limit, PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE + 1, 'workspace', () => '203.0.113.7')

    expect(answers.slice(0, -1).every(({ allowed }) => allowed)).toBe(true)
    expect(answers.at(-1)).toEqual({ allowed: false, retryAfterSeconds: 45 })
  })

  it('lets the visitor quote again in the next minute', () => {
    const time = clock()
    const limit = publicFormLimiter(time.now)
    take(limit, PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE + 1, 'workspace', () => '203.0.113.7')

    time.advance(60_000)

    expect(limit('workspace', '203.0.113.7')).toEqual({ allowed: true })
  })

  it('counts one visitor across every workspace form', () => {
    const limit = publicFormLimiter(clock().now)
    take(limit, PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE, 'workspace-a', () => '203.0.113.7')

    expect(limit('workspace-b', '203.0.113.7').allowed).toBe(false)
  })

  it('stops a workspace answering many visitors at once, and leaves other workspaces alone', () => {
    const limit = publicFormLimiter(clock().now)

    const answers = take(limit, PUBLIC_QUOTES_PER_WORKSPACE_PER_MINUTE + 1, 'busy', (index) => `198.51.100.${index}`)

    expect(answers.slice(0, -1).every(({ allowed }) => allowed)).toBe(true)
    expect(answers.at(-1)?.allowed).toBe(false)
    expect(limit('quiet', '192.0.2.1')).toEqual({ allowed: true })
  })

  it('does not spend the workspace share on a visitor already over its own', () => {
    const limit = publicFormLimiter(clock().now)
    take(limit, PUBLIC_QUOTES_PER_WORKSPACE_PER_MINUTE * 2, 'workspace', () => '203.0.113.7')

    expect(limit('workspace', '192.0.2.1')).toEqual({ allowed: true })
  })
})

describe('public form client address', () => {
  const from = (headers: Record<string, string>, ip?: string) =>
    clientAddress(Object.assign(new Request('http://print.test/', { headers }), ip ? { ip } : {}))

  it('takes the hop the nearest proxy appended, not one the client wrote', () => {
    expect(from({ 'x-forwarded-for': '198.51.100.1, 203.0.113.7' })).toBe('203.0.113.7')
    expect(from({ 'x-forwarded-for': '192.0.2.77, 203.0.113.7' })).toBe('203.0.113.7')
  })

  it('ignores a Cloudflare header the client could send itself', () => {
    expect(from({ 'cf-connecting-ip': '192.0.2.9', 'x-forwarded-for': '203.0.113.7' })).toBe('203.0.113.7')
  })

  it('falls back to X-Real-IP, then the connection address', () => {
    expect([from({ 'x-real-ip': '203.0.113.8' }, '10.0.0.2'), from({}, '10.0.0.2')]).toEqual(['203.0.113.8', '10.0.0.2'])
  })

  it('groups requests with no address at all together', () => {
    expect(from({})).toBe('unknown')
  })
})

describe('public form uploads', () => {
  it('lets one address start only so many uploads a window', () => {
    const time = clock()
    const startUpload = publicUploadLimiter(time.now)
    for (let index = 0; index < PUBLIC_UPLOAD_LIMITS.perClient.uploads; index++)
      expect(startUpload('203.0.113.1')).toEqual({ allowed: true })

    expect(startUpload('203.0.113.1')).toMatchObject({ allowed: false })
    expect(startUpload('203.0.113.2')).toEqual({ allowed: true })
    time.advance(PUBLIC_UPLOAD_LIMITS.perClient.windowMs)
    expect(startUpload('203.0.113.1')).toEqual({ allowed: true })
  })
})

describe('public form tokens', () => {
  const secret = 'deployment-secret'

  it('names the workspace whose page issued it until it expires', () => {
    const token = signPublicFormToken(secret, 'workspace-1', 1_000)

    expect(verifyPublicFormToken(secret, token, 1_000 + PUBLIC_FORM_TOKEN_TTL_MS)).toBe('workspace-1')
    expect(verifyPublicFormToken(secret, token, 1_001 + PUBLIC_FORM_TOKEN_TTL_MS)).toBeUndefined()
  })

  it('refuses a token signed by another deployment or altered to name another workspace', () => {
    const token = signPublicFormToken(secret, 'workspace-1', 0)
    const [, signature] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ workspaceId: 'workspace-2', expiresAt: PUBLIC_FORM_TOKEN_TTL_MS })).toString('base64url')

    expect(verifyPublicFormToken('another-secret', token, 0)).toBeUndefined()
    expect(verifyPublicFormToken(secret, `${forged}.${signature}`, 0)).toBeUndefined()
  })

  it('refuses a token with anything appended to its signature', () => {
    expect(verifyPublicFormToken(secret, `${signPublicFormToken(secret, 'workspace-1', 1_000)}.extra`, 1_000)).toBeUndefined()
  })

  it('refuses malformed tokens', () => {
    for (const token of ['', 'one-part', 'a.b.c', `${Buffer.from('not json').toString('base64url')}.sig`])
      expect(verifyPublicFormToken(secret, token, 0)).toBeUndefined()
  })
})

describe('Turnstile verification', () => {
  afterEach(() => vi.unstubAllGlobals())

  function answer(response: Response) {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => response)
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it("sends the secret, the token, and the visitor's address, and passes only on success", async () => {
    const fetch = answer(Response.json({ success: true }))

    expect(await turnstileVerifier('secret', 'token', '203.0.113.9')).toBe(true)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(TURNSTILE_VERIFY_URL)
    expect(init.method).toBe('POST')
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ secret: 'secret', response: 'token', remoteip: '203.0.113.9' })
  })

  it('leaves out an address it does not know', async () => {
    const fetch = answer(Response.json({ success: true }))

    await turnstileVerifier('secret', 'token', 'unknown')
    expect((fetch.mock.calls[0][1].body as URLSearchParams).has('remoteip')).toBe(false)
  })

  it('fails a refused token, an error answer, and an answer it cannot read', async () => {
    answer(Response.json({ success: false, 'error-codes': ['invalid-input-response'] }))
    expect(await turnstileVerifier('secret', 'token', 'unknown')).toBe(false)
    answer(Response.json({ success: true }, { status: 500 }))
    expect(await turnstileVerifier('secret', 'token', 'unknown')).toBe(false)
    answer(new Response('<html>'))
    expect(await turnstileVerifier('secret', 'token', 'unknown')).toBe(false)
    answer(Response.json({ success: 'true' }))
    expect(await turnstileVerifier('secret', 'token', 'unknown')).toBe(false)
  })
})
