import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SocialAuthProvider } from '../core/auth'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { account, session, user, verification } from '../db/schema'
import { createAuth } from './auth'

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef'
const ORIGIN = 'http://localhost:3000'
const ISSUER = 'https://sso.example.com'
const APPLE = 'https://appleid.apple.com'
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

type Identity = { sub: string; email: string; name?: string }

/**
 * Plays Apple, Google, Discord, and an OpenID Connect issuer for the server: each answers the token exchange of the sign-in it was
 * last sent to (`authorized`) for whoever `signsIn` names, refusing a wrong redirect address or PKCE verifier as a real
 * provider does, and `hold` makes the token endpoints wait until released, as a slow provider does.
 */
function providers() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const identity: Identity = { sub: '', email: '' }
  const authorization = { nonce: '', challenge: '' }
  let held: Promise<void> | undefined
  let release = () => {}
  const exchanged: string[] = []
  // Apple's ID token carries no name: Apple sends it once, beside the code, on the first sign-in.
  const idToken = (issuer: string, audience: string) => {
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${encode({ alg: 'RS256', kid: 'key', typ: 'JWT' })}.${encode({
      iss: issuer,
      aud: audience,
      sub: identity.sub,
      email: identity.email,
      email_verified: true,
      ...(issuer === APPLE ? {} : { name: identity.name ?? 'Native User' }),
      ...(authorization.nonce ? { nonce: authorization.nonce } : {}),
      iat: now,
      exp: now + 300,
    })}`
    return `${unsigned}.${crypto.sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`
  }
  const tokens = (id_token?: string) => Response.json({ access_token: 'access', token_type: 'Bearer', expires_in: 300, id_token })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'key', alg: 'RS256', use: 'sig' }] }
      if (url.href === `${ISSUER}/.well-known/openid-configuration`)
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          id_token_signing_alg_values_supported: ['RS256'],
        })
      if (url.href === `${ISSUER}/jwks` || url.href === 'https://www.googleapis.com/oauth2/v3/certs' || url.href === `${APPLE}/auth/keys`)
        return Response.json(jwks)
      if (url.href === 'https://discord.com/api/users/%40me')
        return Response.json({
          id: identity.sub,
          username: 'native',
          global_name: identity.name,
          email: identity.email,
          verified: true,
          avatar: null,
          discriminator: '0',
        })
      exchanged.push(url.href)
      await held
      const asked = new URLSearchParams(init?.body instanceof URLSearchParams || typeof init?.body === 'string' ? init.body : '')
      const callback = `${ORIGIN}/api/auth/callback/${{ [`${ISSUER}/token`]: 'oidc', 'https://discord.com/api/oauth2/token': 'discord', [`${APPLE}/auth/token`]: 'apple' }[url.href] ?? 'google'}`
      const verifier = asked.get('code_verifier')
      // Discord's sign-in asks for no PKCE challenge, so its exchange carries no verifier.
      const proven = verifier
        ? crypto.createHash('sha256').update(verifier).digest('base64url') === authorization.challenge
        : !authorization.challenge
      if (asked.get('redirect_uri') !== callback || !proven) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      if (url.href === `${ISSUER}/token`) return tokens(idToken(ISSUER, 'oidc-id'))
      if (url.href === 'https://oauth2.googleapis.com/token') return tokens(idToken('https://accounts.google.com', 'google-id'))
      if (url.href === 'https://discord.com/api/oauth2/token') return tokens()
      if (url.href === `${APPLE}/auth/token`) return tokens(idToken(APPLE, 'apple-id'))
      return new Response('not found', { status: 404 })
    }),
  )
  return {
    exchanged,
    authorized: (url: URL) =>
      Object.assign(authorization, { nonce: url.searchParams.get('nonce') ?? '', challenge: url.searchParams.get('code_challenge') ?? '' }),
    signsIn: (next: Identity) => Object.assign(identity, { name: undefined }, next),
    hold: () => {
      held = new Promise((resolve) => (release = resolve))
      return () => {
        held = undefined
        release()
      }
    },
  }
}

const APPLE_PRIVATE_KEY = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' })

/** `nativeSocialSignIn` is the deployment setting, on unless a test says otherwise; `null` leaves it to the server's default. */
async function nativeAuth(
  options: {
    selfSignup?: boolean
    oidcAllowSignup?: boolean
    socialProviders?: SocialAuthProvider[]
    nativeSocialSignIn?: boolean | null
  } = {},
) {
  const provider = providers()
  const repository = await DrizzleRepository.create(createDatabase(':memory:'))
  const setting = { nativeSocialSignIn: options.nativeSocialSignIn ?? true }
  const auth = createAuth(repository.database, SECRET, {
    baseURL: ORIGIN,
    ...(options.nativeSocialSignIn === null ? {} : { nativeSocialSignInAllowed: async () => setting.nativeSocialSignIn }),
    claimInvite: async (token, email) => await repository.claimInviteGlobally(hashToken(token), Date.now(), email),
    completeInvite: async (id, userId) => await repository.completeInviteGlobally(id, userId),
    selfSignupAllowed: async () => options.selfSignup !== false,
    inviteClaimable: async (token, email) => await repository.inviteClaimableGlobally(hashToken(token), Date.now(), email),
    auth: {
      password: true,
      passwordReset: true,
      socialProviders: options.socialProviders ?? ['google', 'discord', 'oidc'],
      apple: { enabled: true, clientId: 'apple-id', clientSecret: APPLE_PRIVATE_KEY, teamId: 'ABCDE12345', keyId: 'KEY1234567' },
      google: { enabled: true, clientId: 'google-id', clientSecret: 'google-secret' },
      discord: { enabled: true, clientId: 'discord-id', clientSecret: 'discord-secret' },
      oidc: { enabled: true, clientId: 'oidc-id', clientSecret: 'oidc-secret', issuer: ISSUER, scopes: ['openid', 'email'], name: 'SSO' },
      oidcAllowSignup: options.oidcAllowSignup,
    },
  })
  const post = (path: string, body: unknown) =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify(body),
      }),
    )
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  /** What the system browser posts from the page the shell opened, before it goes to the provider. */
  const start = async (name: SocialAuthProvider, extra: Record<string, unknown> = {}) =>
    await post('/native-auth-token/start', { action: 'sign-in', provider: name, challenge, next: '/', ...extra })
  const authorize = async (name: SocialAuthProvider, extra: Record<string, unknown> = {}) => {
    const started = await start(name, extra)
    expect(started.status).toBe(200)
    const url = new URL(((await started.json()) as { url: string }).url)
    provider.authorized(url)
    return url
  }
  /** The provider sending the system browser back, which holds no cookie of this site. */
  const callback = async (name: SocialAuthProvider, authorization: URL, code = 'code') =>
    await auth.handler(new Request(`${ORIGIN}/api/auth/callback/${name}?code=${code}&state=${authorization.searchParams.get('state')}`))
  /**
   * Apple sending the system browser back: a cross-site form post of the code, and of the person's name on their first
   * sign-in, which Better Auth turns into the GET the browser then follows.
   */
  const appleCallback = async (authorization: URL, name?: { firstName: string; lastName: string }) => {
    const posted = await auth.handler(
      new Request(`${ORIGIN}/api/auth/callback/apple`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: APPLE, 'sec-fetch-site': 'cross-site' },
        body: new URLSearchParams({
          code: 'code',
          state: authorization.searchParams.get('state')!,
          ...(name ? { user: JSON.stringify({ name }) } : {}),
        }).toString(),
      }),
    )
    expect(posted.status).toBe(302)
    return await auth.handler(new Request(posted.headers.get('location')!))
  }
  const signIn = async (name: SocialAuthProvider, identity: Identity, extra: Record<string, unknown> = {}) => {
    const authorization = await authorize(name, extra)
    provider.signsIn(identity)
    return await callback(name, authorization)
  }
  /** Who the answer a callback left for the shell signs in, read from the stored exchange and the session it names. */
  const answered = async (response: Response) => {
    const location = new URL(response.headers.get('location') ?? '')
    const fragment = new URLSearchParams(location.hash.slice(1))
    const id = fragment.get('id')
    const token = fragment.get('token')
    if (!id || !token) return undefined
    const digest = crypto.createHash('sha256').update(token).digest('base64url')
    const stored = await repository.database
      .select()
      .from(verification)
      .where(eq(verification.identifier, `native-auth:${id}:${digest}`))
      .get()
    if (!stored) return undefined
    const record = JSON.parse(stored.value) as { sessionToken: string; challenge: string; next: string; provider: string }
    const signedIn = await repository.database
      .select({ email: user.email })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(eq(session.token, record.sessionToken))
      .get()
    return { email: signedIn?.email, challenge: record.challenge, next: record.next, provider: record.provider }
  }
  const signUpWithPassword = async (email: string) => {
    const { headers } = await auth.api.signUpEmail({ body: { email, password: 'password1234', name: 'Member' }, returnHeaders: true })
    return new Headers({
      cookie: headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; '),
    })
  }
  const linkAccount = async (email: string, providerId: string, accountId: string) => {
    const member = await repository.database.select({ id: user.id }).from(user).where(eq(user.email, email)).get()
    const now = new Date()
    await repository.database
      .insert(account)
      .values({ id: crypto.randomUUID(), accountId, providerId, userId: member!.id, createdAt: now, updatedAt: now })
  }
  const sessionCount = async () => (await repository.database.select().from(session).all()).length
  /** The id and token the callback put in the fragment for the shell. */
  const fragment = (response: Response) => Object.fromEntries(new URLSearchParams(new URL(response.headers.get('location')!).hash.slice(1)))
  /**
   * What the shell's WebView posts with the answer and its verifier: JSON from a script, or a form whose navigation lands on
   * the destination. A form names only the origin signals a test passes in `headers`.
   */
  const proof = async (
    endpoint: 'exchange' | 'consume',
    answer: Record<string, string>,
    sent: { verifier?: string; cookie?: string; headers?: Record<string, string>; navigation?: boolean } = {},
  ) => {
    const body = { ...answer, verifier: sent.verifier ?? verifier, ...(sent.navigation ? { navigation: '1' } : {}) }
    const headers: Record<string, string> = sent.navigation
      ? { 'content-type': 'application/x-www-form-urlencoded' }
      : { 'content-type': 'application/json', origin: ORIGIN }
    return await auth.handler(
      new Request(`${ORIGIN}/api/auth/native-auth-token/${endpoint}`, {
        method: 'POST',
        headers: { ...headers, ...(sent.cookie ? { cookie: sent.cookie } : {}), ...sent.headers },
        body: sent.navigation ? new URLSearchParams(body).toString() : JSON.stringify(body),
      }),
    )
  }
  const sessionCookie = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ')
  const signedInAs = async (cookie: string) => (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.email
  const accountsOf = async (email: string) =>
    (
      await repository.database
        .select({ providerId: account.providerId })
        .from(account)
        .innerJoin(user, eq(user.id, account.userId))
        .where(eq(user.email, email))
        .all()
    ).map((row) => row.providerId)
  return {
    fragment,
    proof,
    sessionCookie,
    signedInAs,
    accountsOf,
    ...provider,
    repository,
    auth,
    post,
    start,
    authorize,
    callback,
    appleCallback,
    signIn,
    answered,
    challenge,
    signUpWithPassword,
    linkAccount,
    sessionCount,
    setNativeSocialSignIn: (enabled: boolean) => (setting.nativeSocialSignIn = enabled),
  }
}

describe('native sign-in through the system browser', () => {
  let cleanup: (() => void) | undefined
  afterEach(() => {
    cleanup?.()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const open = async (options?: Parameters<typeof nativeAuth>[0]) => {
    const harness = await nativeAuth(options)
    cleanup = () => void harness.repository.close()
    return harness
  }

  // Discord names its accounts by numeric snowflake, and the OpenID Connect provider keys a subject by its issuer.
  it.each([
    ['google', '1001', '1001'],
    ['discord', '80351110224678912', '80351110224678912'],
    ['oidc', '1001', `${ISSUER}#1001`],
  ] as const)('leaves a %s sign-in for the shell and none for the system browser', async (name, sub, accountId) => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', name, accountId)

    const response = await native.signIn(name, { sub, email: 'member@example.com' }, { next: '/requests?view=queue' })

    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location')!)
    expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/native-auth`)
    expect(Object.fromEntries(location.searchParams)).toEqual({
      action: 'sign-in',
      challenge: native.challenge,
      complete: 'true',
      next: '/requests?view=queue',
      provider: name,
    })
    expect(response.headers.getSetCookie().filter((cookie) => cookie.includes('session_token'))).toEqual([])
    expect(await native.answered(response)).toEqual({
      email: 'member@example.com',
      challenge: native.challenge,
      next: '/requests?view=queue',
      provider: name,
    })
  })

  it('finds an OpenID Connect account by its exact subject', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'oidc', `${ISSUER}#1001 `)

    const response = await native.signIn('oidc', { sub: '1001 ', email: 'member@example.com' })

    expect(await native.answered(response)).toMatchObject({ email: 'member@example.com' })
  })

  it('lets a session nobody collects lapse with its answer', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', '1001')
    const before = Date.now()

    await native.signIn('google', { sub: '1001', email: 'member@example.com' })

    const sessions = await native.repository.database.select({ expiresAt: session.expiresAt }).from(session).all()
    expect(sessions).toHaveLength(2)
    expect(Math.min(...sessions.map((row) => row.expiresAt.getTime()))).toBeLessThanOrEqual(before + 3 * 60 * 1000 + 1000)
  })

  it('tells the shell when the person cancelled at the provider', async () => {
    const native = await open()
    const authorization = await native.authorize('google')

    const response = await native.auth.handler(
      new Request(`${ORIGIN}/api/auth/callback/google?error=access_denied&state=${authorization.searchParams.get('state')}`),
    )

    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('access_denied')
  })

  it('keeps a provider the deployment has not enabled out of native sign-in', async () => {
    const native = await open({ socialProviders: ['google'] })

    expect((await native.start('discord')).status).toBe(403)
    expect((await native.start('google')).status).toBe(200)
  })

  it.each(['//evil.example/', 'https://evil.example/', '/\\evil.example', 'requests', '/?__native_auth=1'])(
    'refuses to land a native sign-in at %s',
    async (next) => {
      const native = await open()

      expect((await native.start('google', { next })).status).toBe(400)
    },
  )

  it('refuses a challenge that is not a PKCE value', async () => {
    const native = await open()

    expect((await native.start('google', { challenge: 'short' })).status).toBe(400)
  })

  it('creates an account only where the web sign-in would', async () => {
    const native = await open()

    const uninvited = await native.signIn('google', { sub: 'new', email: 'new@example.com' })
    const requested = await native.signIn('google', { sub: 'new', email: 'new@example.com' }, { requestSignUp: true })

    expect(new URL(uninvited.headers.get('location')!).searchParams.get('error')).toBe('signup_disabled')
    expect(await native.answered(uninvited)).toBeUndefined()
    expect(await native.answered(requested)).toMatchObject({ email: 'new@example.com' })
  })

  it('signs up with Apple through the system browser, keeping the name Apple sends only once', async () => {
    const native = await open({ socialProviders: ['apple'] })
    const authorization = await native.authorize('apple', { requestSignUp: true })
    native.signsIn({ sub: '001234.apple', email: 'relay@privaterelay.appleid.com' })

    expect(`${authorization.origin}${authorization.pathname}`).toBe('https://appleid.apple.com/auth/authorize')
    expect(authorization.searchParams.get('response_mode')).toBe('form_post')
    const response = await native.appleCallback(authorization, { firstName: 'Ada', lastName: 'Lovelace' })

    expect(await native.answered(response)).toMatchObject({ email: 'relay@privaterelay.appleid.com', provider: 'apple' })
    expect(response.headers.getSetCookie().filter((cookie) => cookie.includes('session_token'))).toEqual([])
    const created = await native.repository.database
      .select({ name: user.name, accountId: account.accountId })
      .from(user)
      .innerJoin(account, eq(account.userId, user.id))
      .where(eq(user.email, 'relay@privaterelay.appleid.com'))
      .get()
    expect(created).toEqual({ name: 'Ada Lovelace', accountId: '001234.apple' })
  })

  it('signs an existing Apple account in through the system browser without the name', async () => {
    const native = await open({ socialProviders: ['apple'] })
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'apple', '001234.apple')
    const authorization = await native.authorize('apple')
    native.signsIn({ sub: '001234.apple', email: 'member@example.com' })

    expect(await native.answered(await native.appleCallback(authorization))).toMatchObject({
      email: 'member@example.com',
      provider: 'apple',
    })
  })

  it('keeps Apple out of native sign-in until the deployment enables it', async () => {
    const native = await open({ socialProviders: ['google'] })

    expect((await native.start('apple')).status).toBe(403)
  })

  it('keeps self-signup closed for native sign-up', async () => {
    const native = await open({ selfSignup: false })
    await native.signUpWithPassword('first@example.com')

    const response = await native.signIn('google', { sub: 'new', email: 'new@example.com' }, { requestSignUp: true })

    expect(await native.answered(response)).toBeUndefined()
    expect(await native.repository.countUsers()).toBe(1)
  })

  it('keeps OpenID Connect sign-up off when the deployment turned it off', async () => {
    const native = await open({ oidcAllowSignup: false })
    await native.signUpWithPassword('first@example.com')

    const response = await native.signIn('oidc', { sub: 'new', email: 'new@example.com' }, { requestSignUp: true })

    expect(await native.answered(response)).toBeUndefined()
    expect(await native.repository.countUsers()).toBe(1)
  })

  it('refuses a callback that arrives on another provider than the one it started', async () => {
    const native = await open({ oidcAllowSignup: false })
    await native.signUpWithPassword('first@example.com')
    const authorization = await native.authorize('oidc', { requestSignUp: true })
    native.signsIn({ sub: 'new', email: 'new@example.com' })

    const response = await native.callback('google', authorization)

    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('provider_refused')
    expect(await native.repository.countUsers()).toBe(1)
  })

  it('does not link a provider to an existing account by its email', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')

    const response = await native.signIn('google', { sub: 'member', email: 'member@example.com' }, { requestSignUp: true })

    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('account_not_linked')
    expect(await native.answered(response)).toBeUndefined()
  })

  it('signs a two-factor account in through its provider as the web callback does', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.repository.database.update(user).set({ twoFactorEnabled: true }).where(eq(user.email, 'member@example.com'))
    await native.linkAccount('member@example.com', 'google', 'member')

    const response = await native.signIn('google', { sub: 'member', email: 'member@example.com' })

    expect(await native.answered(response)).toMatchObject({ email: 'member@example.com' })
  })

  it('refuses a callback once the provider window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', 'member')
    const authorization = await native.authorize('google')
    native.signsIn({ sub: 'member', email: 'member@example.com' })

    vi.setSystemTime(Date.now() + 11 * 60 * 1000)
    const response = await native.callback('google', authorization)

    expect(await native.answered(response)).toBeUndefined()
    expect(native.exchanged).toEqual([])
  })

  it('gives a repeated callback the answer it gave the first', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', 'member')
    const authorization = await native.authorize('google')
    native.signsIn({ sub: 'member', email: 'member@example.com' })

    const first = await native.callback('google', authorization)
    const repeated = await native.callback('google', authorization)

    expect(repeated.headers.get('location')).toBe(first.headers.get('location'))
    expect(native.exchanged).toHaveLength(1)
    expect(await native.sessionCount()).toBe(2)
  })

  it('gives a callback that repeats one still asking the provider the same answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', 'member')
    const authorization = await native.authorize('google')
    native.signsIn({ sub: 'member', email: 'member@example.com' })
    const release = native.hold()

    const first = native.callback('google', authorization)
    await vi.waitFor(() => expect(native.exchanged).toHaveLength(1))
    const repeated = native.callback('google', authorization)
    await vi.advanceTimersByTimeAsync(1000)
    release()
    await vi.advanceTimersByTimeAsync(1000)

    const [answer, again] = await Promise.all([first, repeated])
    expect(again.headers.get('location')).toBe(answer.headers.get('location'))
    expect(await native.answered(again)).toMatchObject({ email: 'member@example.com' })
    expect(native.exchanged).toHaveLength(1)
  })

  it('keeps the answer from a callback that brings another code', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', 'member')
    const authorization = await native.authorize('google')
    native.signsIn({ sub: 'member', email: 'member@example.com' })
    await native.callback('google', authorization)

    const forged = await native.callback('google', authorization, 'other-code')

    expect(new URL(forged.headers.get('location')!).pathname).not.toBe('/native-auth')
    expect(await native.answered(forged)).toBeUndefined()
  })

  it('leaves the web sign-in callback to Better Auth', async () => {
    const native = await open()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', 'member')
    const started = await native.auth.api.signInSocial({ body: { provider: 'google', callbackURL: '/' }, returnHeaders: true })
    const authorization = new URL(started.response.url!)
    native.authorized(authorization)
    native.signsIn({ sub: 'member', email: 'member@example.com' })
    const cookies = started.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ')

    const response = await native.auth.handler(
      new Request(`${ORIGIN}/api/auth/callback/google?code=code&state=${authorization.searchParams.get('state')}`, {
        headers: { cookie: cookies },
      }),
    )

    expect(response.headers.get('location')).toBe('/')
    expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('better-auth.session_token='))).toBe(true)
  })
})

describe('collecting a native sign-in in the shell', () => {
  let cleanup: (() => void) | undefined
  afterEach(() => {
    cleanup?.()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const member = async (options?: Parameters<typeof nativeAuth>[0]) => {
    const native = await nativeAuth(options)
    cleanup = () => void native.repository.close()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', '1001')
    return native
  }
  const signedInAnswer = async (native: Awaited<ReturnType<typeof nativeAuth>>, next = '/') =>
    native.fragment(await native.signIn('google', { sub: '1001', email: 'member@example.com' }, { next }))

  it('signs the WebView in with the answer and its verifier, once', async () => {
    const native = await member()
    const answer = await signedInAnswer(native, '/plan')

    const exchanged = await native.proof('exchange', answer)

    expect(exchanged.status).toBe(200)
    expect(await exchanged.json()).toEqual({ id: answer.id, action: 'sign-in', provider: 'google', next: '/plan' })
    expect(await native.signedInAs(native.sessionCookie(exchanged))).toBe('member@example.com')
    expect((await native.proof('consume', answer)).status).toBe(200)
    expect((await native.proof('exchange', answer)).status).toBe(400)
  })

  it('keeps the collected session past the window an uncollected one lapses in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const native = await member()
    const exchanged = await native.proof('exchange', await signedInAnswer(native))

    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)

    expect(await native.signedInAs(native.sessionCookie(exchanged))).toBe('member@example.com')
  })

  it('refuses the answer to anyone without the verifier', async () => {
    const native = await member()
    const answer = await signedInAnswer(native)

    const exchanged = await native.proof('exchange', answer, { verifier: crypto.randomBytes(32).toString('base64url') })

    expect(exchanged.status).toBe(400)
    expect(native.sessionCookie(exchanged)).not.toContain('session_token')
  })

  it('spends the answer only for the verifier, so nobody else can spend it before the shell collects it', async () => {
    const native = await member()
    const answer = await signedInAnswer(native)

    expect((await native.proof('consume', answer, { verifier: crypto.randomBytes(32).toString('base64url') })).status).toBe(400)
    expect((await native.proof('exchange', answer)).status).toBe(200)
  })

  it('refuses the answer once its window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const native = await member()
    const answer = await signedInAnswer(native)

    vi.setSystemTime(Date.now() + 4 * 60 * 1000)

    expect((await native.proof('exchange', answer)).status).toBe(400)
  })

  it('refuses the answer once the provider it signed in with is no longer linked', async () => {
    const native = await member()
    const answer = await signedInAnswer(native)
    await native.repository.database.delete(account).where(eq(account.providerId, 'google'))

    const exchanged = await native.proof('exchange', answer)

    expect(exchanged.status).toBe(400)
    expect(native.sessionCookie(exchanged)).not.toContain('session_token')
  })

  it('lands a form navigation on the destination, signed in', async () => {
    const native = await member()
    const answer = await signedInAnswer(native, '/plan?view=week')

    const exchanged = await native.proof('exchange', answer, { navigation: true, headers: { origin: ORIGIN } })

    expect(exchanged.status).toBe(302)
    const destination = new URL(exchanged.headers.get('location')!)
    expect(`${destination.origin}${destination.pathname}`).toBe(`${ORIGIN}/plan`)
    expect(Object.fromEntries(destination.searchParams)).toEqual({ view: 'week', __native_auth: answer.id })
    expect(exchanged.headers.get('cache-control')).toBe('no-store')
    expect(await native.signedInAs(native.sessionCookie(exchanged))).toBe('member@example.com')
  })

  it('sends a refused form navigation back to sign-in', async () => {
    const native = await member()
    const answer = await signedInAnswer(native)

    const exchanged = await native.proof('exchange', answer, {
      navigation: true,
      headers: { origin: ORIGIN },
      verifier: crypto.randomBytes(32).toString('base64url'),
    })

    expect(exchanged.headers.get('location')).toBe(`${ORIGIN}/sign-in?__native_auth_error=${answer.id}`)
    expect(native.sessionCookie(exchanged)).not.toContain('session_token')
  })

  it.each<Record<string, string>>([
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    // A sandboxed frame on another site says `null`, and a plain-HTTP page or an older Safari sends no Fetch Metadata.
    { origin: 'null' },
    { origin: 'null', 'sec-fetch-site': 'cross-site' },
    // A browser that sends neither, such as Firefox before 70, still names the page that posted the form.
    { referer: 'https://evil.example/form' },
    // Unless the page that posted it asked for no referrer, which leaves nothing to tell its site by.
    {},
  ])('refuses a proof another site posts: %o', async (headers) => {
    const native = await member()
    const answer = await signedInAnswer(native)

    const exchanged = await native.proof('exchange', answer, { navigation: true, headers })

    expect(exchanged.status).toBe(403)
    expect((await native.proof('exchange', answer)).status).toBe(200)
  })

  it.each<Record<string, string>>([
    { origin: ORIGIN },
    { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'none' },
    { origin: 'null', 'sec-fetch-site': 'none' },
    { referer: `${ORIGIN}/plan` },
  ])('lands a form the WebView posts itself: %o', async (headers) => {
    const native = await member()
    const answer = await signedInAnswer(native, '/plan')

    const exchanged = await native.proof('exchange', answer, { navigation: true, headers })

    expect(exchanged.headers.get('location')).toBe(`${ORIGIN}/plan?__native_auth=${answer.id}`)
    expect(await native.signedInAs(native.sessionCookie(exchanged))).toBe('member@example.com')
  })

  it('leaves an origin missing from any other auth request to Better Auth', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!

    const started = await native.auth.handler(
      new Request(`${ORIGIN}/api/auth/native-auth-token/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: webView },
        body: JSON.stringify({ action: 'sign-in', provider: 'google', challenge: 'a'.repeat(43), next: '/' }),
      }),
    )

    expect(started.status).toBe(403)
  })

  it('links a provider to the account the WebView is signed in as', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const answer = native.fragment(
      await native.signIn('discord', { sub: '80351110224678912', email: 'elsewhere@example.com' }, { action: 'link', next: '/account' }),
    )
    expect(await native.accountsOf('second@example.com')).toEqual(['credential'])

    const exchanged = await native.proof('exchange', answer, { cookie: webView })

    expect(await exchanged.json()).toEqual({ id: answer.id, action: 'link', provider: 'discord', next: '/account' })
    expect((await native.accountsOf('second@example.com')).sort()).toEqual(['credential', 'discord'])
    // Unlinking stays the WebView's own account action, the same one the web uses.
    await native.auth.manageAccount.unlinkAccount({ headers: new Headers({ cookie: webView }), providerId: 'discord' })
    expect(await native.accountsOf('second@example.com')).toEqual(['credential'])
  })

  it('links Apple to the account the WebView is signed in as', async () => {
    const native = await member({ socialProviders: ['google', 'apple'] })
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const authorization = await native.authorize('apple', { action: 'link', next: '/account' })
    native.signsIn({ sub: '001234.apple', email: 'relay@privaterelay.appleid.com' })
    const answer = native.fragment(await native.appleCallback(authorization))

    const exchanged = await native.proof('exchange', answer, { cookie: webView })

    expect(await exchanged.json()).toEqual({ id: answer.id, action: 'link', provider: 'apple', next: '/account' })
    expect((await native.accountsOf('second@example.com')).sort()).toEqual(['apple', 'credential'])
  })

  it('links nothing for a WebView that is not signed in', async () => {
    const native = await member()
    const answer = native.fragment(
      await native.signIn('discord', { sub: '80351110224678912', email: 'elsewhere@example.com' }, { action: 'link', next: '/account' }),
    )

    expect((await native.proof('exchange', answer)).status).toBe(400)
    expect(await native.repository.database.select().from(account).where(eq(account.providerId, 'discord')).all()).toEqual([])
  })

  it('accepts the invite a native sign-up continues to', async () => {
    const native = await member({ selfSignup: false })
    await native.repository.createInvite({
      id: 'inv-native',
      tokenHash: hashToken('native-token'),
      role: 'requester',
      recipientEmail: 'customer@example.com',
      expiresAt: Date.now() + 60_000,
    })

    const answer = native.fragment(
      await native.signIn('google', { sub: '2002', email: 'customer@example.com' }, { next: '/invite/native-token', requestSignUp: true }),
    )
    const exchanged = await native.proof('exchange', answer)

    expect(await native.signedInAs(native.sessionCookie(exchanged))).toBe('customer@example.com')
    const customer = await native.repository.database.select().from(user).where(eq(user.email, 'customer@example.com')).get()
    expect(await native.repository.listWorkspacesForUser(customer!.id)).toEqual([
      expect.objectContaining({ id: 'test-workspace', role: 'member' }),
    ])
    expect((await native.repository.findInvite(hashToken('native-token')))?.usedAt).toBeDefined()
  })
})

describe('native social sign-in switched off', () => {
  let cleanup: (() => void) | undefined
  afterEach(() => {
    cleanup?.()
    vi.unstubAllGlobals()
  })
  const member = async (options?: Parameters<typeof nativeAuth>[0]) => {
    const native = await nativeAuth(options)
    cleanup = () => void native.repository.close()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', '1001')
    return native
  }

  it('is off on a deployment that never turned it on', async () => {
    const native = await member({ nativeSocialSignIn: null })

    expect((await native.start('google')).status).toBe(403)
  })

  it('refuses to start a native sign-in', async () => {
    const native = await member({ nativeSocialSignIn: false })

    expect((await native.start('google')).status).toBe(403)
  })

  it('gives the shell no session when the provider answers after it went off', async () => {
    const native = await member()
    const authorization = await native.authorize('google')
    const sessions = await native.sessionCount()
    native.setNativeSocialSignIn(false)

    native.signsIn({ sub: '1001', email: 'member@example.com' })
    const response = await native.callback('google', authorization)

    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('native_sign_in_off')
    expect(native.fragment(response)).toEqual({})
    expect(await native.sessionCount()).toBe(sessions)
  })

  it('gives a callback the browser repeats after it went off the refusal, not the answer it gave the first', async () => {
    const native = await member()
    const authorization = await native.authorize('google')
    native.signsIn({ sub: '1001', email: 'member@example.com' })
    const first = await native.callback('google', authorization)
    expect(native.fragment(first)).toHaveProperty('token')
    native.setNativeSocialSignIn(false)

    const repeated = await native.callback('google', authorization)

    expect(new URL(repeated.headers.get('location')!).searchParams.get('error')).toBe('native_sign_in_off')
    expect(native.fragment(repeated)).toEqual({})
  })

  it('refuses to collect or spend an answer left before it went off, until it is back on', async () => {
    const native = await member()
    const answer = native.fragment(await native.signIn('google', { sub: '1001', email: 'member@example.com' }))
    native.setNativeSocialSignIn(false)

    const collected = await native.proof('exchange', answer)
    const navigated = await native.proof('exchange', answer, { navigation: true, headers: { origin: ORIGIN } })
    const spent = await native.proof('consume', answer)

    expect(collected.status).toBe(403)
    expect(native.sessionCookie(collected)).not.toContain('session_token')
    expect(navigated.status).toBe(302)
    expect(new URL(navigated.headers.get('location')!).pathname).toBe('/sign-in')
    expect(native.sessionCookie(navigated)).not.toContain('session_token')
    expect(spent.status).toBe(403)
    native.setNativeSocialSignIn(true)
    const exchanged = await native.proof('exchange', answer)
    expect(await native.signedInAs(native.sessionCookie(exchanged))).toBe('member@example.com')
  })

  it('leaves password sign-in alone', async () => {
    const native = await member({ nativeSocialSignIn: false })

    const signedIn = await native.post('/sign-in/email', { email: 'member@example.com', password: 'password1234' })

    expect(signedIn.status).toBe(200)
    expect(await native.signedInAs(native.sessionCookie(signedIn))).toBe('member@example.com')
  })
})
