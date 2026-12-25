import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SocialAuthProvider } from '../core/auth'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { nativeAuthStartClientData, nativeLinkNext } from '../contracts/nativeAuth'
import type { NativePlatform } from '../contracts/nativeBridge'
import { account, nativeAppKey, session, user, verification } from '../db/schema'
import { createAuth } from './auth'
import { nativeAppBinding, type NativeAppBinding, type NativeStartProof } from './nativeAttestation'
import { parseAuthSessionMessage, type AuthSessionRequest } from '../../mobile/src/nativeAuth'
import {
  signInWithProvider,
  VerifiedAuthRefused,
  type AppAttestDevice,
  type PlayIntegrityDevice,
  type VerifiedAuthDevice,
  type VerifiedSignIn,
} from '../../mobile/src/verifiedAuth'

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
const KEY_ID = Buffer.alloc(32, 7).toString('base64')

/**
 * Plays the app binding: it binds `platforms`, which a test may withdraw or restore, and takes every proof while `proves`
 * holds, recording what each start asked it to prove. The real checks have their own tests in `nativeAttestation.test.ts`.
 */
function fakeBinding(platforms: NativePlatform[]) {
  const proved: { platform: NativePlatform; proof: NativeStartProof; clientData: string }[] = []
  const registered: { keyId: string; challenge: string }[] = []
  const state = { proves: true }
  const bound = new Set(platforms)
  const binding: NativeAppBinding = {
    platforms: bound,
    shellSettings: (platform): Record<string, string> => (platform === 'android' ? { cloudProjectNumber: '123456789' } : {}),
    registerKey: async (_keys, { keyId, challenge }) => {
      registered.push({ keyId, challenge })
      return state.proves
    },
    verifyStart: async (_keys, platform, proof, clientData) => {
      proved.push({ platform, proof, clientData })
      return state.proves
    },
  }
  return { binding, bound, proved, registered, state }
}

/**
 * `nativeSocialSignIn` is the deployment setting, on unless a test says otherwise; `null` leaves it to the server's default.
 * `platforms` are the ones the app binding binds, both unless a test says otherwise.
 */
async function nativeAuth(
  options: {
    selfSignup?: boolean
    oidcAllowSignup?: boolean
    socialProviders?: SocialAuthProvider[]
    nativeSocialSignIn?: boolean | null
    platforms?: NativePlatform[]
    binding?: NativeAppBinding
  } = {},
) {
  const provider = providers()
  const repository = await DrizzleRepository.create(createDatabase(':memory:'))
  const setting = { nativeSocialSignIn: options.nativeSocialSignIn ?? true }
  const app = fakeBinding(options.platforms ?? ['ios', 'android'])
  const auth = createAuth(repository.database, SECRET, {
    baseURL: ORIGIN,
    nativeAppBinding: options.binding ?? app.binding,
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
  /** The shell asking for a nonce for its next start; a refused one leaves a nonce the server never issued. */
  const nonce = async (platform: NativePlatform = 'ios') => {
    const issued = await post('/native-auth-token/nonce', { platform })
    return issued.status === 200 ? ((await issued.json()) as { nonce: string }).nonce : 'n'.repeat(43)
  }
  /** Every attempt a start gave the shell, by id, with the token the shell keeps to collect it. */
  const attempts = new Map<string, string>()
  /** What the shell posts to start a provider's sign-in: its request, a fresh nonce, and the proof the binding checks. */
  const start = async (name: SocialAuthProvider, extra: Record<string, unknown> = {}) => {
    const platform = (extra.platform as NativePlatform | undefined) ?? 'ios'
    const proof = platform === 'ios' ? { keyId: KEY_ID, assertion: 'assertion' } : { integrityToken: 'integrity-token' }
    const body = {
      action: 'sign-in',
      provider: name,
      challenge,
      next: '/',
      requestSignUp: false,
      platform,
      nonce: await nonce(platform),
      ...proof,
      ...extra,
    }
    const started = await post('/native-auth-token/start', body)
    if (started.status !== 200) return started
    const attempt = (await started.clone().json()) as { id: string; token: string }
    attempts.set(attempt.id, attempt.token)
    return started
  }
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
  /** The return the callback sent the system browser to: the page, and its query. */
  const returned = (response: Response) => {
    const location = new URL(response.headers.get('location') ?? '')
    return { page: `${location.origin}${location.pathname}`, query: Object.fromEntries(location.searchParams), hash: location.hash }
  }
  /**
   * What the shell collects the attempt a return names with: the id and the completion code the return carried, and the
   * token its start gave it.
   */
  const answer = (response: Response) => {
    const { attempt: id = '', code = '' } = returned(response).query
    return { id, token: attempts.get(id) ?? '', code }
  }
  /** Who the answer a callback left for the shell signs in, read from the stored exchange and the session it names. */
  const answered = async (response: Response) => {
    const { id, token } = answer(response)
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
  /**
   * What the shell's WebView posts with the answer and its verifier: JSON from a script, or a form whose navigation lands on
   * the destination. A form names only the origin signals a test passes in `headers`.
   */
  const proof = async (
    endpoint: 'exchange' | 'consume',
    collected: Record<string, string>,
    sent: { verifier?: string; cookie?: string; headers?: Record<string, string>; navigation?: boolean } = {},
  ) => {
    const body = { ...collected, verifier: sent.verifier ?? verifier, ...(sent.navigation ? { navigation: '1' } : {}) }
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
  /** The page of the account `cookie` is signed in as asking for a link: what it then has the shell start. */
  const linkRequest = async (name: SocialAuthProvider, cookie: string) => {
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth/native-auth-token/link`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify({ provider: name }),
      }),
    )
    expect(response.status).toBe(200)
    return { action: 'link' as const, next: nativeLinkNext('/account', ((await response.json()) as { intent: string }).intent) }
  }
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
    app,
    nonce,
    returned,
    answer,
    verifier,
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
    linkRequest,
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
    // The return names the attempt and carries its completion code, which collects nothing without the token and the
    // verifier the shell holds.
    expect(native.returned(response)).toEqual({
      page: `${ORIGIN}/native-auth/return`,
      query: { attempt: native.answer(response).id, code: expect.stringMatching(/^[\w-]{43}$/) },
      hash: '',
    })
    expect(response.headers.get('location')).not.toContain(native.answer(response).token)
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

    expect(native.returned(response).query.error).toBe('access_denied')
  })

  it('starts only what the app proved: the start, its nonce, this site, and the PKCE challenge', async () => {
    const native = await open()
    const nonce = await native.nonce('android')

    const started = await native.post('/native-auth-token/start', {
      action: 'link',
      provider: 'google',
      challenge: native.challenge,
      next: '/account',
      requestSignUp: false,
      platform: 'android',
      nonce,
      integrityToken: 'integrity-token',
    })

    expect(started.status).toBe(200)
    expect(started.headers.get('cache-control')).toBe('no-store')
    expect(native.app.proved).toEqual([
      {
        platform: 'android',
        proof: { integrityToken: 'integrity-token' },
        clientData: nativeAuthStartClientData({
          platform: 'android',
          origin: ORIGIN,
          nonce,
          action: 'link',
          provider: 'google',
          next: '/account',
          requestSignUp: false,
          challenge: native.challenge,
        }),
      },
    ])
  })

  it('hands the shell what it needs to prove a start with its nonce', async () => {
    const native = await open()

    const issued = await native.post('/native-auth-token/nonce', { platform: 'android' })

    expect(issued.headers.get('cache-control')).toBe('no-store')
    expect(await issued.json()).toEqual({ nonce: expect.stringMatching(/^[\w-]{43}$/), cloudProjectNumber: '123456789' })
  })

  it('refuses a start the app did not prove, and burns its nonce', async () => {
    const native = await open()
    native.app.state.proves = false
    const nonce = await native.nonce()

    const refused = await native.start('google', { nonce })
    native.app.state.proves = true
    const again = await native.start('google', { nonce })

    expect([refused.status, (await refused.json()).message, again.status]).toEqual([403, 'app_not_proven', 403])
    expect(native.app.proved).toHaveLength(1)
  })

  it.each<[string, (native: Awaited<ReturnType<typeof nativeAuth>>) => Promise<Record<string, unknown>>]>([
    ['a nonce the server never issued', async () => ({ nonce: 'n'.repeat(43) })],
    ['a nonce issued for the other platform', async (native) => ({ nonce: await native.nonce('android') })],
    [
      'a nonce already spent',
      async (native) => {
        const nonce = await native.nonce()
        expect((await native.start('google', { nonce })).status).toBe(200)
        return { nonce }
      },
    ],
  ])('refuses a start with %s, before asking the app for its proof', async (_, sent) => {
    const native = await open()
    const extra = await sent(native)
    const proofs = native.app.proved.length

    const started = await native.start('google', extra)

    expect([started.status, (await started.json()).message]).toEqual([403, 'app_not_proven'])
    expect(native.app.proved).toHaveLength(proofs)
  })

  it('refuses a nonce once its window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const native = await open()
    const nonce = await native.nonce()

    vi.setSystemTime(Date.now() + 6 * 60 * 1000)

    expect((await native.start('google', { nonce })).status).toBe(403)
  })

  it('keeps native sign-in off a platform the deployment cannot bind to the app', async () => {
    const native = await open({ platforms: ['ios'] })

    expect((await native.post('/native-auth-token/nonce', { platform: 'android' })).status).toBe(403)
    expect((await native.start('google', { platform: 'android' })).status).toBe(403)
    expect((await native.start('google', { platform: 'ios' })).status).toBe(200)
  })

  it('keeps native sign-in off where the deployment binds no platform, whatever the setting says', async () => {
    const native = await open({ platforms: [] })

    expect((await native.start('google')).status).toBe(403)
    expect((await native.post('/native-auth-token/nonce', { platform: 'ios' })).status).toBe(403)
    expect(native.app.proved).toEqual([])
  })

  it('keeps an iOS key once Apple attests it for this site and nonce', async () => {
    const native = await open()
    const nonce = await native.nonce('ios')

    const kept = await native.post('/native-auth-token/key', { nonce, keyId: KEY_ID, attestation: 'attestation' })
    native.app.state.proves = false
    const refused = await native.post('/native-auth-token/key', { nonce: await native.nonce('ios'), keyId: KEY_ID, attestation: 'forged' })
    const replayed = await native.post('/native-auth-token/key', { nonce, keyId: KEY_ID, attestation: 'attestation' })

    expect([kept.status, refused.status, replayed.status]).toEqual([200, 403, 403])
    expect(native.app.registered[0]).toEqual({
      keyId: KEY_ID,
      challenge: JSON.stringify(['stlquest-native-auth-key', 1, ORIGIN, nonce, KEY_ID]),
    })
    expect(native.app.registered).toHaveLength(2)
  })

  it('refuses a key on an Android nonce', async () => {
    const native = await open()

    const refused = await native.post('/native-auth-token/key', { nonce: await native.nonce('android'), keyId: KEY_ID, attestation: 'a' })

    expect(refused.status).toBe(403)
    expect(native.app.registered).toEqual([])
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

  it('sends the shell back refused when reading the provider answer fails unexpectedly', async () => {
    const native = await open()
    const authorization = await native.authorize('google')
    const answering = globalThis.fetch
    // Google hands back an ID token that is not a JWT, so reading who signed in throws instead of refusing.
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
      (input instanceof Request ? input.url : input instanceof URL ? input.href : input) === 'https://oauth2.googleapis.com/token'
        ? Response.json({ access_token: 'access', token_type: 'Bearer', expires_in: 300, id_token: 'not-a-jwt' })
        : answering(input, init),
    )

    const response = await native.callback('google', authorization)

    expect({ error: native.returned(response).query.error, users: await native.repository.countUsers() }).toEqual({
      error: 'provider_refused',
      users: 0,
    })
  })

  it('allows each client 10 nonces, key registrations, and starts a minute', async () => {
    const native = await open()
    const from = (path: string, client: string, body: unknown) =>
      native.auth.handler(
        new Request(`${ORIGIN}/api/auth${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': client },
          body: JSON.stringify(body),
        }),
      )
    const statuses = async (path: string, client: string, body: unknown) => {
      const seen: number[] = []
      for (let request = 0; request < 11; request++) seen.push((await from(path, client, body)).status)
      return {
        allowed: seen.slice(0, 10).every((status) => status !== 429),
        eleventh: seen[10],
        other: (await from(path, '203.0.113.99', body)).status !== 429,
      }
    }

    expect({
      nonce: await statuses('/native-auth-token/nonce', '203.0.113.1', { platform: 'ios' }),
      key: await statuses('/native-auth-token/key', '203.0.113.2', { nonce: 'n'.repeat(43), keyId: KEY_ID, attestation: 'attestation' }),
      start: await statuses('/native-auth-token/start', '203.0.113.3', { platform: 'ios', nonce: 'n'.repeat(43) }),
      link: await statuses('/native-auth-token/link', '203.0.113.4', { provider: 'google' }),
    }).toEqual({
      nonce: { allowed: true, eleventh: 429, other: true },
      key: { allowed: true, eleventh: 429, other: true },
      start: { allowed: true, eleventh: 429, other: true },
      link: { allowed: true, eleventh: 429, other: true },
    })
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

    expect(new URL(forged.headers.get('location')!).pathname).not.toBe('/native-auth/return')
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
    native.answer(await native.signIn('google', { sub: '1001', email: 'member@example.com' }, { next }))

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

  it('refuses an answer a server before the app binding left, whose return went to the custom scheme', async () => {
    const native = await member()
    const fresh = await signedInAnswer(native)
    const kept = await native.repository.database
      .select()
      .from(verification)
      .where(eq(verification.identifier, `native-auth:${fresh.id}:${crypto.createHash('sha256').update(fresh.token).digest('base64url')}`))
      .get()
    const { protocol: _, ...legacy } = JSON.parse(kept!.value) as Record<string, unknown>
    await native.repository.database
      .update(verification)
      .set({ value: JSON.stringify(legacy) })
      .where(eq(verification.id, kept!.id))

    expect((await native.proof('exchange', fresh)).status).toBe(400)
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

  // The real app on someone else's phone can start a sign-in and send its provider address to a victim. The victim's
  // browser, not that app's authentication session, then gets the return, so the starter never holds its code.
  it.each([
    ['missing', undefined],
    ['wrong', crypto.randomBytes(32).toString('base64url')],
  ])("refuses a starter whose return's completion code is %s", async (_, code) => {
    const native = await member()
    const { code: _carried, ...held } = await signedInAnswer(native)
    const collected = code ? { ...held, code } : held

    const exchanged = await native.proof('exchange', collected)

    expect({
      exchanged: exchanged.status,
      cookie: native.sessionCookie(exchanged).includes('session_token'),
      consumed: (await native.proof('consume', collected)).status,
    }).toEqual({ exchanged: 400, cookie: false, consumed: 400 })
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
        body: JSON.stringify({
          action: 'sign-in',
          provider: 'google',
          challenge: 'a'.repeat(43),
          next: '/',
          requestSignUp: false,
          platform: 'ios',
          nonce: await native.nonce(),
          keyId: KEY_ID,
          assertion: 'assertion',
        }),
      }),
    )

    expect(started.status).toBe(403)
    expect(native.app.proved).toEqual([])
  })

  it('links a provider to the account that asked for it', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const answer = native.answer(
      await native.signIn(
        'discord',
        { sub: '80351110224678912', email: 'elsewhere@example.com' },
        await native.linkRequest('discord', webView),
      ),
    )
    expect(await native.accountsOf('second@example.com')).toEqual(['credential'])

    const exchanged = await native.proof('exchange', answer, { cookie: webView })

    expect(await exchanged.json()).toEqual({ id: answer.id, action: 'link', provider: 'discord', next: '/account' })
    expect((await native.accountsOf('second@example.com')).sort()).toEqual(['credential', 'discord'])
    // Unlinking stays the WebView's own account action, the same one the web uses.
    await native.auth.manageAccount.unlinkAccount({ headers: new Headers({ cookie: webView }), providerId: 'discord' })
    expect(await native.accountsOf('second@example.com')).toEqual(['credential'])
  })

  it('links Apple to the account that asked for it', async () => {
    const native = await member({ socialProviders: ['google', 'apple'] })
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const authorization = await native.authorize('apple', await native.linkRequest('apple', webView))
    native.signsIn({ sub: '001234.apple', email: 'relay@privaterelay.appleid.com' })
    const answer = native.answer(await native.appleCallback(authorization))

    const exchanged = await native.proof('exchange', answer, { cookie: webView })

    expect(await exchanged.json()).toEqual({ id: answer.id, action: 'link', provider: 'apple', next: '/account' })
    expect((await native.accountsOf('second@example.com')).sort()).toEqual(['apple', 'credential'])
  })

  const DISCORD = { sub: '80351110224678912', email: 'elsewhere@example.com' }
  const discordLinks = async (native: Awaited<ReturnType<typeof member>>) =>
    await native.repository.database.select().from(account).where(eq(account.providerId, 'discord')).all()

  const refusal = async (response: Response) => [response.status, ((await response.json()) as { message?: string }).message]

  it('links nothing once the WebView switched to another account', async () => {
    const native = await member()
    const asker = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const switched = (await native.signUpWithPassword('third@example.com')).get('cookie')!
    const answer = native.answer(await native.signIn('discord', DISCORD, await native.linkRequest('discord', asker)))

    const exchanged = await native.proof('exchange', answer, { cookie: switched })

    expect([exchanged.status, await exchanged.json()]).toEqual([
      400,
      expect.objectContaining({ message: 'This link was started from another account' }),
    ])
    expect(await discordLinks(native)).toEqual([])
  })

  it('links nothing for a page that names no intent, and lands its form on a fresh page', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const answer = native.answer(await native.signIn('discord', DISCORD, { action: 'link', next: '/account' }))

    const landed = await native.proof('exchange', answer, { cookie: webView, navigation: true, headers: { origin: ORIGIN } })

    expect(landed.headers.get('location')).toBe(`${ORIGIN}/sign-in?__native_auth_error=${answer.id}`)
    expect(await discordLinks(native)).toEqual([])
  })

  it('starts one link per intent', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const link = await native.linkRequest('discord', webView)

    expect((await native.start('discord', link)).status).toBe(200)
    expect(await refusal(await native.start('discord', link))).toEqual([403, 'link_intent_invalid'])
  })

  it('refuses an intent once its window has passed', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const link = await native.linkRequest('discord', webView)
    vi.useFakeTimers({ now: Date.now() + 5 * 60 * 1000 + 1, toFake: ['Date'] })

    expect(await refusal(await native.start('discord', link))).toEqual([403, 'link_intent_invalid'])
  })

  it('refuses an intent the server never recorded, or recorded for another provider', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!

    await native.linkRequest('discord', webView)

    const unknown = await native.start('discord', { action: 'link', next: nativeLinkNext('/account', 'never-recorded') })
    expect(await refusal(unknown)).toEqual([403, 'link_intent_invalid'])
    const another = await native.start('google', await native.linkRequest('discord', webView))
    expect(await refusal(another)).toEqual([403, 'link_intent_invalid'])
  })

  it('keeps an intent whose start the app did not prove, so the shell can prove it again', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const link = await native.linkRequest('discord', webView)
    native.app.state.proves = false
    expect((await native.start('discord', link)).status).toBe(403)
    native.app.state.proves = true

    expect((await native.start('discord', link)).status).toBe(200)
  })

  it('records an intent only for a signed-in account on this site', async () => {
    const native = await member()
    const webView = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const ask = async (headers: Record<string, string>) =>
      (
        await native.auth.handler(
          new Request(`${ORIGIN}/api/auth/native-auth-token/link`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ provider: 'discord' }),
          }),
        )
      ).status

    expect(await ask({ origin: ORIGIN })).toBe(401)
    expect(await ask({ origin: 'https://evil.example', cookie: webView })).toBe(403)
    native.setNativeSocialSignIn(false)
    expect(await ask({ origin: ORIGIN, cookie: webView })).toBe(403)
  })

  it('links nothing for a WebView that is not signed in', async () => {
    const native = await member()
    const asker = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    const answer = native.answer(await native.signIn('discord', DISCORD, await native.linkRequest('discord', asker)))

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

    const answer = native.answer(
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
    expect(await native.answered(response)).toBeUndefined()
    expect(await native.sessionCount()).toBe(sessions)
  })

  it('gives a callback the browser repeats after it went off the refusal, not the answer it gave the first', async () => {
    const native = await member()
    const authorization = await native.authorize('google')
    native.signsIn({ sub: '1001', email: 'member@example.com' })
    const first = await native.callback('google', authorization)
    expect(await native.answered(first)).toMatchObject({ email: 'member@example.com' })
    native.setNativeSocialSignIn(false)

    const repeated = await native.callback('google', authorization)

    expect(native.returned(repeated).query).toEqual({ attempt: native.answer(first).id, error: 'native_sign_in_off' })
  })

  it('refuses to collect or spend an answer left before it went off, until it is back on', async () => {
    const native = await member()
    const answer = native.answer(await native.signIn('google', { sub: '1001', email: 'member@example.com' }))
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

  it("gives the shell no session when the provider answers after its platform's binding was withdrawn", async () => {
    const native = await member()
    const authorization = await native.authorize('google')
    const sessions = await native.sessionCount()
    native.app.bound.delete('ios')

    native.signsIn({ sub: '1001', email: 'member@example.com' })
    const response = await native.callback('google', authorization)

    expect(native.app.bound.has('android')).toBe(true)
    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('native_sign_in_off')
    expect(await native.answered(response)).toBeUndefined()
    expect(await native.sessionCount()).toBe(sessions)
  })

  it("refuses to collect or spend an answer once its platform's binding was withdrawn, while another stays bound", async () => {
    const native = await member()
    const answer = native.answer(await native.signIn('google', { sub: '1001', email: 'member@example.com' }))
    native.app.bound.delete('ios')

    const collected = await native.proof('exchange', answer)
    const spent = await native.proof('consume', answer)

    expect(collected.status).toBe(403)
    expect(native.sessionCookie(collected)).not.toContain('session_token')
    expect(spent.status).toBe(403)
    native.app.bound.add('ios')
    expect(await native.signedInAs(native.sessionCookie(await native.proof('exchange', answer)))).toBe('member@example.com')
  })

  it('leaves password sign-in alone', async () => {
    const native = await member({ nativeSocialSignIn: false })

    const signedIn = await native.post('/sign-in/email', { email: 'member@example.com', password: 'password1234' })

    expect(signedIn.status).toBe(200)
    expect(await native.signedInAs(native.sessionCookie(signedIn))).toBe('member@example.com')
  })
})

describe('an iOS start proven with App Attest', () => {
  let cleanup: (() => void) | undefined
  afterEach(() => {
    cleanup?.()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  const sha256 = (...parts: Uint8Array[]) => {
    const digest = crypto.createHash('sha256')
    for (const part of parts) digest.update(part)
    return digest.digest()
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  /** An assertion as the app's App Attest key signs it: CBOR of the signature and the authenticator data. */
  const assertion = (clientData: string, counter: number) => {
    const count = Buffer.alloc(4)
    count.writeUInt32BE(counter)
    const authenticatorData = Buffer.concat([sha256(Buffer.from('ABCDE12345.quest.stl')), Buffer.from([0x40]), count])
    const signature = crypto.sign('sha256', sha256(authenticatorData, sha256(Buffer.from(clientData))), privateKey)
    const head = (major: number, length: number) =>
      length < 24 ? Buffer.from([(major << 5) | length]) : Buffer.from([(major << 5) | 24, length])
    const text = (value: string) => Buffer.concat([head(3, value.length), Buffer.from(value)])
    const bytes = (value: Buffer) => Buffer.concat([head(2, value.length), value])
    return Buffer.concat([head(5, 2), text('signature'), bytes(signature), text('authenticatorData'), bytes(authenticatorData)]).toString(
      'base64',
    )
  }
  /** The real binding, with a key Apple attested for this install already kept in the plugin's table. */
  const attested = async () => {
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STLQUEST_HOSTED_APPLE_TEAM_ID', 'ABCDE12345')
    vi.stubEnv('STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT', 'production')
    const native = await nativeAuth({ binding: nativeAppBinding() })
    cleanup = () => void native.repository.close()
    await native.repository.database.insert(nativeAppKey).values({
      id: 'key-row',
      keyId: KEY_ID,
      publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      counter: 3,
      environment: 'production',
      createdAt: new Date(),
    })
    return native
  }
  /** The start the shell sends, with the assertion its key made over exactly that start. */
  const proven = async (native: Awaited<ReturnType<typeof attested>>, counter: number, change: Record<string, unknown> = {}) => {
    const nonce = await native.nonce('ios')
    const request = { action: 'sign-in' as const, provider: 'google', next: '/', requestSignUp: false, challenge: native.challenge }
    const clientData = nativeAuthStartClientData({ platform: 'ios', origin: ORIGIN, nonce, ...request })
    return { ...request, platform: 'ios', nonce, keyId: KEY_ID, assertion: assertion(clientData, counter), ...change }
  }
  const counter = async (native: Awaited<ReturnType<typeof attested>>) =>
    (await native.repository.database.select({ counter: nativeAppKey.counter }).from(nativeAppKey).get())?.counter

  it('starts the sign-in and moves the key past the counter it signed with', async () => {
    const native = await attested()

    const started = await native.post('/native-auth-token/start', await proven(native, 4))

    expect(started.status).toBe(200)
    expect(new URL(((await started.json()) as { url: string }).url).hostname).toBe('accounts.google.com')
    expect(await counter(native)).toBe(4)
  })

  it.each<[string, number, Record<string, unknown>]>([
    ['a counter the key already used', 3, {}],
    ['another destination than the one it signed', 4, { next: '/account' }],
    ['another PKCE challenge than the one it signed', 4, { challenge: 'd'.repeat(43) }],
    ['a key the server never kept', 4, { keyId: Buffer.alloc(32, 8).toString('base64') }],
  ])('refuses %s, and leaves the key as it was', async (_, signedWith, change) => {
    const native = await attested()

    const started = await native.post('/native-auth-token/start', await proven(native, signedWith, change))

    expect([started.status, (await started.json()).message]).toEqual([403, 'app_not_proven'])
    expect(await counter(native)).toBe(3)
  })

  it('takes a start once when two race on the same counter', async () => {
    const native = await attested()
    const first = await proven(native, 4)
    const second = await proven(native, 4)

    const statuses = (await Promise.all([first, second].map((body) => native.post('/native-auth-token/start', body)))).map(
      ({ status }) => status,
    )

    expect(statuses.sort((a, b) => a - b)).toEqual([200, 403])
    expect(await counter(native)).toBe(4)
  })

  it('refuses an attestation that does not chain to Apple, and keeps no key', async () => {
    const native = await attested()

    const kept = await native.post('/native-auth-token/key', {
      nonce: await native.nonce('ios'),
      keyId: Buffer.alloc(32, 9).toString('base64'),
      attestation: Buffer.from('not an attestation').toString('base64'),
    })

    expect(kept.status).toBe(403)
    expect(await native.repository.database.select().from(nativeAppKey).all()).toHaveLength(1)
  })
})

describe('the STL Quest app shell signing in against this server', () => {
  const PLAY_PROJECT = '123456789'
  const APP_URL = `${ORIGIN}/`
  const request = { action: 'sign-in', provider: 'google', next: '/plan', requestSignUp: false } as const
  const keyId = (seed: number) => Buffer.alloc(32, seed).toString('base64')
  const hex = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex')
  let cleanup: (() => void) | undefined
  afterEach(() => {
    cleanup?.()
    vi.unstubAllGlobals()
  })

  /**
   * Plays a phone and the platform services for the shell's own start code. The device signs exactly what the shell asks
   * it to, and the binding takes only a proof of exactly what the server rebuilt: a key attested over the server's key
   * challenge, an App Attest assertion over the server's client data, or a Play token over its SHA-256 in hex.
   */
  async function phone(platform: NativePlatform, options: { storedKey?: string; enclave?: string[] } = {}) {
    const registered = new Set<string>()
    const binding: NativeAppBinding = {
      platforms: new Set(['ios', 'android']),
      shellSettings: (asked): Record<string, string> => (asked === 'android' ? { cloudProjectNumber: PLAY_PROJECT } : {}),
      registerKey: async (_keys, input) =>
        input.attestation === `attested:${input.keyId}:${input.challenge}` && Boolean(registered.add(input.keyId)),
      verifyStart: async (_keys, asked, proof, clientData) =>
        asked === 'ios'
          ? registered.has(proof.keyId ?? '') && proof.assertion === `signed:${proof.keyId}:${clientData}`
          : proof.integrityToken === `token:${PLAY_PROJECT}:${hex(clientData)}`,
    }
    const native = await nativeAuth({ binding })
    cleanup = () => void native.repository.close()
    await native.signUpWithPassword('member@example.com')
    await native.linkAccount('member@example.com', 'google', '1001')
    const state = {
      cookie: '',
      storedKey: options.storedKey ?? null,
      enclave: new Set(options.enclave ?? (options.storedKey ? [options.storedKey] : [])),
      generated: 0,
      keyPosts: 0,
    }
    const play = { prepared: null as string | null, expires: false }
    const browser = { cancels: false, returnUrl: '', signsIn: { sub: '1001', email: 'member@example.com' } }
    const common = {
      randomBytes: (count) => crypto.randomBytes(count),
      sha256: async (value) => crypto.createHash('sha256').update(value, 'utf8').digest(),
      // Android's networking adds the web view's cookie to the app's own requests.
      fetch: (url, init) => {
        if (url.endsWith('/native-auth-token/key')) state.keyPosts += 1
        const headers = new Headers(init.headers)
        if (state.cookie) headers.set('cookie', state.cookie)
        return native.auth.handler(new Request(url, { ...init, headers }))
      },
      open: async (url, returnUrl) => {
        browser.returnUrl = returnUrl.href
        const authorization = new URL(url)
        native.authorized(authorization)
        native.signsIn(browser.signsIn)
        const answered = browser.cancels
          ? await native.auth.handler(
              new Request(`${ORIGIN}/api/auth/callback/google?error=access_denied&state=${authorization.searchParams.get('state')}`),
            )
          : await native.callback('google', authorization)
        return answered.headers.get('location')
      },
    } satisfies Omit<VerifiedAuthDevice, 'platform'>
    const appAttest: AppAttestDevice = {
      storedKey: async () => state.storedKey,
      storeKey: async (stored) => void (state.storedKey = stored),
      generateKey: async () => {
        const generated = keyId(100 + (state.generated += 1))
        state.enclave.add(generated)
        return generated
      },
      attestKey: async (attested, challenge) => `attested:${attested}:${challenge}`,
      generateAssertion: async (signer, clientData) => {
        if (!state.enclave.has(signer)) throw Object.assign(new Error('Invalid key provided'), { code: 'ERR_APP_INTEGRITY_INVALID_KEY' })
        return `signed:${signer}:${clientData}`
      },
    }
    const playIntegrity: PlayIntegrityDevice = {
      prepare: async (project) => void (play.prepared = project),
      request: async (requestHash) => {
        // Google expires a prepared provider; the next request on it fails until it is prepared again.
        if (play.expires) {
          play.expires = false
          play.prepared = null
        }
        if (!play.prepared) throw new Error('Integrity token provider is not prepared')
        return `token:${play.prepared}:${requestHash}`
      },
    }
    const device: VerifiedAuthDevice = platform === 'ios' ? { ...common, platform, appAttest } : { ...common, platform, playIntegrity }
    /** Collects what the shell signed in with, as its WebView does, and says whom it signed in. */
    const collect = async (outcome: VerifiedSignIn) => {
      if (outcome.kind !== 'answered') return outcome
      const { id, token, code, verifier } = outcome.pending.answer
      const exchanged = await native.proof('exchange', { id, token, code }, { verifier })
      return await native.signedInAs(native.sessionCookie(exchanged))
    }
    return {
      native,
      appAttest,
      state,
      play,
      browser,
      collect,
      signIn: (asked: AuthSessionRequest = request) => signInWithProvider(asked, device, APP_URL),
    }
  }

  it('signs in on iPhone by attesting a key once, proving each start, and collecting the verified return', async () => {
    const shell = await phone('ios')

    expect(await shell.collect(await shell.signIn())).toBe('member@example.com')
    expect(await shell.collect(await shell.signIn())).toBe('member@example.com')
    // A fresh key for each sign-in would leave the second one stored.
    expect([shell.state.storedKey, shell.browser.returnUrl]).toEqual([keyId(101), `${ORIGIN}/native-auth/return`])
  })

  it('signs in on Android with a Play Integrity token over the start, preparing the provider again once it expires', async () => {
    const shell = await phone('android')

    expect(await shell.collect(await shell.signIn())).toBe('member@example.com')
    shell.play.expires = true
    expect(await shell.collect(await shell.signIn())).toBe('member@example.com')
  })

  it("starts on Android while the web view's session cookie rides along on the app's own request", async () => {
    const shell = await phone('android')
    shell.state.cookie = (await shell.native.signUpWithPassword('other@example.com')).get('cookie') ?? ''

    expect(await shell.collect(await shell.signIn())).toBe('member@example.com')
  })

  it.each(['ios', 'android'] as const)('carries the intent of a link the page asks for, on %s', async (platform) => {
    const shell = await phone(platform)
    const { native } = shell
    const cookie = (await native.signUpWithPassword('second@example.com')).get('cookie')!
    shell.browser.signsIn = { sub: '2002', email: 'elsewhere@example.com' }
    const message = { type: 'auth-session', provider: 'google', requestSignUp: false, ...(await native.linkRequest('google', cookie)) }

    const outcome = await shell.signIn(parseAuthSessionMessage(JSON.stringify(message))!)

    if (outcome.kind !== 'answered') throw new Error(outcome.kind)
    const { id, token, code, verifier } = outcome.pending.answer
    const exchanged = await native.proof('exchange', { id, token, code }, { verifier, cookie })
    expect(await exchanged.json()).toEqual({ id, action: 'link', provider: 'google', next: '/account' })
    expect((await native.accountsOf('second@example.com')).sort()).toEqual(['credential', 'google'])
  })

  it('keeps the answer the shell collects for as long as the server keeps it, with the destination the page asked for', async () => {
    const shell = await phone('ios')
    const before = Date.now()

    const outcome = await shell.signIn()

    expect(outcome).toMatchObject({ kind: 'answered', pending: { ...request, answer: { next: '/plan' } } })
    const expiresAt = outcome.kind === 'answered' ? outcome.pending.expiresAt : 0
    expect(expiresAt - before).toBeGreaterThanOrEqual(3 * 60 * 1000)
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(3 * 60 * 1000)
  })

  it.each([
    ['the server forgot', { storedKey: keyId(1) }],
    ['the Secure Enclave lost after a reinstall', { storedKey: keyId(1), enclave: [] }],
  ])('replaces a stored App Attest key %s, once, and signs in', async (_, options) => {
    const shell = await phone('ios', options)

    expect(await shell.collect(await shell.signIn())).toBe('member@example.com')
    expect(shell.state.storedKey).toBe(keyId(101))
  })

  it('keeps its key and stops when the deployment keeps native sign-in off', async () => {
    const shell = await phone('ios')
    await shell.signIn()
    shell.native.setNativeSocialSignIn(false)

    await expect(shell.signIn()).rejects.toEqual(new VerifiedAuthRefused('native_sign_in_off'))
    expect(shell.state.storedKey).toBe(keyId(101))
  })

  it.each([
    ['replacing a stored key', keyId(1)],
    ['on a fresh install', undefined],
  ])('stops after the one fresh key the server refuses too, %s', async (_, storedKey) => {
    const shell = await phone('ios', { storedKey })
    shell.appAttest.attestKey = async (attested) => `attested:${attested}:another challenge`

    await expect(shell.signIn()).rejects.toEqual(new VerifiedAuthRefused('app_not_proven'))
    expect([shell.state.storedKey, shell.state.keyPosts]).toEqual([null, 1])
  })

  it('reports the refusal the return carries, such as the person cancelling at the provider', async () => {
    const shell = await phone('ios')
    shell.browser.cancels = true

    expect(await shell.signIn()).toEqual({ kind: 'refused', error: 'access_denied' })
  })
})
