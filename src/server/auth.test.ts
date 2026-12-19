import crypto from 'node:crypto'
import type { AuthContext } from 'better-auth'
import { setTokenUtil } from 'better-auth/oauth2'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmailDelivery, EmailMessage } from '../adapters/email'
import type { AuthAdapterConfig } from '../core/auth'
import { MAX_USER_NAME_LENGTH } from '../core/identity'
import { MAX_WORKSPACE_NAME_LENGTH } from '../core/workspaces'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { account, user } from '../db/schema'
import { createAuth } from './auth'
import { OIDC_DISCOVERY_TIMEOUT_MS } from './integrations'
import { withAuthInvite, withAuthProvisioning } from './authInvite'

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef'
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

function decodeBase32(value: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = value
    .split('')
    .map((character) => alphabet.indexOf(character).toString(2).padStart(5, '0'))
    .join('')
  return Buffer.from(bits.match(/.{8}/g)?.map((byte) => Number.parseInt(byte, 2)) ?? []).toString()
}

async function build(options?: { onUserDeleting?: (userId: string) => Promise<void>; auth?: AuthAdapterConfig; selfSignup?: boolean }) {
  const repository = await DrizzleRepository.create(createDatabase(':memory:'))
  const auth = createAuth(repository.database, SECRET, {
    claimInvite: async (token, email) => await repository.claimInviteGlobally(hashToken(token), Date.now(), email),
    completeInvite: async (id, userId) => await repository.completeInviteGlobally(id, userId),
    selfSignupAllowed: async () => options?.selfSignup !== false,
    inviteClaimable: async (token, email) => await repository.inviteClaimableGlobally(hashToken(token), Date.now(), email),
    onUserDeleting: options?.onUserDeleting,
    auth: options?.auth,
  })
  return { repository, auth }
}

// Turns the set-cookie headers from one auth response into request headers
// for the next call, the way a browser would.
function cookieHeaders(headers: Headers) {
  const cookies = headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
  return new Headers({ cookie: cookies })
}

function mergeCookieHeaders(current: Headers, response: Headers) {
  const cookies = new Map(
    (current.get('cookie') ?? '')
      .split('; ')
      .filter(Boolean)
      .map((cookie) => cookie.split(/=(.*)/s).slice(0, 2) as [string, string]),
  )
  for (const cookie of response.getSetCookie()) {
    const [name, value] = cookie.split(';')[0].split(/=(.*)/s).slice(0, 2)
    cookies.set(name, value)
  }
  return new Headers({ cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') })
}

function createUser(auth: ReturnType<typeof createAuth>, input: Parameters<typeof auth.api.createUser>[0]) {
  return withAuthProvisioning(() => auth.api.createUser(input))
}

async function listAccounts(repository: DrizzleRepository) {
  return await repository.database.select().from(user).all()
}

// Signs Alice up with a password and links her to an OIDC subject under one issuer, then returns an auth instance for
// another issuer that serves the same subject.
async function oidcLinkUnderPreviousIssuer(options?: { selfSignup?: boolean; oidcAllowSignup?: boolean; freshInstall?: boolean }) {
  const issuers = ['https://old.example.com', 'https://new.example.com']
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const pending = { sub: '', email: '', nonce: '' }
  const idToken = (issuer: string) => {
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${encode({ alg: 'RS256', kid: 'key', typ: 'JWT' })}.${encode({
      iss: issuer,
      aud: 'oidc-id',
      sub: pending.sub,
      email: pending.email,
      email_verified: true,
      nonce: pending.nonce,
      iat: now,
      exp: now + 300,
    })}`
    return `${unsigned}.${crypto.sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const issuer = url.origin
      if (url.pathname === '/.well-known/openid-configuration')
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ['RS256'],
        })
      if (url.pathname === '/jwks')
        return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'key', alg: 'RS256', use: 'sig' }] })
      return Response.json({ access_token: 'access', token_type: 'Bearer', expires_in: 300, id_token: idToken(issuer) })
    }),
  )
  const repository = await DrizzleRepository.create(createDatabase(':memory:'))
  const authFor = (issuer: string) =>
    createAuth(repository.database, SECRET, {
      baseURL: 'http://localhost:3000',
      selfSignupAllowed: async () => options?.selfSignup !== false,
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['oidc'],
        oidcAllowSignup: options?.oidcAllowSignup,
        oidc: { enabled: true, clientId: 'oidc-id', clientSecret: 'oidc-secret', issuer, scopes: ['openid', 'email'], name: 'SSO' },
      },
    })
  const completeOidc = async (
    auth: ReturnType<typeof createAuth>,
    cookies: Headers,
    url: string,
    identity: { sub: string; email: string },
  ) => {
    const authorization = new URL(url)
    Object.assign(pending, identity, { nonce: authorization.searchParams.get('nonce') ?? '' })
    const callback = await auth.handler(
      new Request(`http://localhost:3000/api/auth/callback/oidc?code=code&state=${authorization.searchParams.get('state')}`, {
        headers: cookies,
      }),
    )
    return (await auth.api.getSession({ headers: cookieHeaders(callback.headers) }))?.user.email
  }
  const signIn = async (auth: ReturnType<typeof createAuth>, identity: { sub: string; email: string }, requestSignUp = false) => {
    const started = await auth.api.signInSocial({ body: { provider: 'oidc', callbackURL: '/', requestSignUp }, returnHeaders: true })
    return await completeOidc(auth, cookieHeaders(started.headers), started.response.url!, identity)
  }
  const oldIssuer = authFor(issuers[0])
  let session = new Headers()
  const link = async (auth: ReturnType<typeof createAuth>, sub: string) => {
    const linking = await auth.api.linkSocialAccount({
      body: { provider: 'oidc', callbackURL: '/' },
      headers: session,
      returnHeaders: true,
    })
    await completeOidc(auth, mergeCookieHeaders(session, linking.headers), linking.response.url, { sub, email: 'alice@example.com' })
  }
  if (!options?.freshInstall) {
    const { headers } = await oldIssuer.api.signUpEmail({
      body: { email: 'alice@example.com', password: 'password1234', name: 'Alice' },
      returnHeaders: true,
    })
    session = cookieHeaders(headers)
    await link(oldIssuer, '1')
  }
  return { repository, session, oldIssuer, newIssuer: authFor(issuers[1]), signIn, link }
}

describe('better-auth integration', () => {
  let cleanup: (() => void) | undefined
  afterEach(() => cleanup?.())

  it('reports internal handler errors without reporting expected API errors', async () => {
    const repository = await DrizzleRepository.create(createDatabase(':memory:'))
    cleanup = () => repository.close()
    const failure = new Error('user hook failed')
    const errors: unknown[] = []
    const auth = createAuth(repository.database, SECRET, {
      baseURL: 'http://localhost',
      onUserCreated: () => {
        throw failure
      },
      onError: (error) => errors.push(error),
    })
    const body = JSON.stringify({ email: 'user@example.com', password: 'password1234', name: 'User' })

    const internal = await auth.handler(
      new Request('http://localhost/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body,
      }),
    )
    const invalidCredentials = await auth.handler(
      new Request('http://localhost/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ email: 'missing@example.com', password: 'wrong-password' }),
      }),
    )

    expect(internal.status).toBe(500)
    expect(invalidCredentials.status).toBe(401)
    expect(errors).toEqual([failure])
  })

  it('accepts the public origin forwarded by a trusted reverse proxy', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    const response = await auth.handler(
      new Request('http://container:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://stlquest-pr-111.tronite.workers.dev',
          'x-forwarded-host': 'stlquest-pr-111.tronite.workers.dev',
          'x-forwarded-proto': 'https',
        },
        body: JSON.stringify({ email: 'missing@example.com', password: 'wrong-password' }),
      }),
    )

    expect(response.status).toBe(401)
  })

  describe('Sign in with Apple', () => {
    const apple = {
      enabled: true,
      clientId: 'quest.stl.web',
      clientSecret: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }),
      teamId: 'ABCDE12345',
      keyId: 'KEY1234567',
    }
    const withApple = (socialProviders: AuthAdapterConfig['socialProviders'] = ['apple']): AuthAdapterConfig => ({
      password: true,
      passwordReset: true,
      socialProviders,
      apple,
    })
    const startSignIn = (auth: ReturnType<typeof createAuth>) =>
      auth.handler(
        new Request('http://localhost/api/auth/sign-in/social', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost' },
          body: JSON.stringify({ provider: 'apple', callbackURL: '/' }),
        }),
      )
    /** Apple's form post back to the callback, from a browser that sends the cookie it just set. */
    const crossSitePost = (auth: ReturnType<typeof createAuth>, path: string, { json = false } = {}) =>
      auth.handler(
        new Request(`http://localhost/api/auth${path}`, {
          method: 'POST',
          headers: {
            'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded',
            origin: 'https://appleid.apple.com',
            cookie: 'better-auth.state=state',
          },
          body: json ? '{}' : new URLSearchParams({ code: 'code', state: 'state' }).toString(),
        }),
      )

    afterEach(() => vi.unstubAllGlobals())

    it('offers Apple sign-in only while it is configured and enabled', async () => {
      const enabled = await build({ auth: withApple() })
      const configuredOnly = await build({ auth: withApple([]) })
      const unconfigured = await build()
      cleanup = () => [enabled, configuredOnly, unconfigured].forEach(({ repository }) => repository.close())

      const started = await startSignIn(enabled.auth)

      expect(started.status).toBe(200)
      const url = new URL(((await started.json()) as { url: string }).url)
      expect(`${url.origin}${url.pathname}`).toBe('https://appleid.apple.com/auth/authorize')
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        client_id: 'quest.stl.web',
        response_mode: 'form_post',
        redirect_uri: 'http://localhost/api/auth/callback/apple',
      })
      expect((await startSignIn(configuredOnly.auth)).status).toBe(403)
      expect((await startSignIn(unconfigured.auth)).status).toBe(403)
    })

    it('hands Apple a client secret that is still valid on a server that has run for longer than six months', async () => {
      const { repository, auth } = await build({ auth: withApple() })
      cleanup = () => repository.close()
      const provider = (await auth.$context).socialProviders.find(({ id }) => id === 'apple')!
      const sent: URLSearchParams[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          sent.push(new URLSearchParams(init?.body as URLSearchParams))
          return Response.json({ access_token: 'access', token_type: 'Bearer', expires_in: 3600 })
        }),
      )
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 200 * 24 * 60 * 60 * 1000 })
      try {
        await provider.validateAuthorizationCode({ code: 'code', redirectURI: 'http://localhost/api/auth/callback/apple' })
        const { exp } = JSON.parse(Buffer.from(sent[0]!.get('client_secret')!.split('.')[1]!, 'base64url').toString()) as { exp: number }
        expect(exp * 1000).toBeGreaterThan(Date.now())
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps the other sign-in methods working when the Apple key cannot sign', async () => {
      const errors: unknown[] = []
      const repository = await DrizzleRepository.create(createDatabase(':memory:'))
      cleanup = () => repository.close()
      const auth = createAuth(repository.database, SECRET, {
        auth: { ...withApple(), apple: { ...apple, clientSecret: 'not a key' } },
        onError: (error) => errors.push(error),
      })

      expect((await startSignIn(auth)).status).not.toBe(200)
      await expect(
        auth.api.signUpEmail({ body: { email: 'user@example.com', password: 'password1234', name: 'User' } }),
      ).resolves.toMatchObject({ user: { email: 'user@example.com' } })
    })

    it('accepts Apple’s cross-site form post only on its own callback, and only once Apple is configured', async () => {
      const configured = await build({ auth: withApple() })
      const unconfigured = await build()
      cleanup = () => [configured, unconfigured].forEach(({ repository }) => repository.close())

      const callback = await crossSitePost(configured.auth, '/callback/apple')

      expect(callback.status).toBe(302)
      expect(new URL(callback.headers.get('location')!).pathname).toBe('/api/auth/callback/apple')
      expect((await crossSitePost(configured.auth, '/sign-out', { json: true })).status).toBe(403)
      expect((await crossSitePost(unconfigured.auth, '/callback/apple')).status).toBe(403)
    })

    it('revokes the Apple grant when the person removes Apple sign-in, and removes it even when Apple cannot be reached', async () => {
      const revoked: string[] = []
      let reachable = true
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if ((input instanceof Request ? input.url : input.toString()) !== 'https://appleid.apple.com/auth/revoke')
            return new Response('not found', { status: 404 })
          if (!reachable) throw new TypeError('fetch failed')
          revoked.push(new URLSearchParams(init?.body as URLSearchParams).get('token')!)
          return new Response(null, { status: 200 })
        }),
      )
      const { repository, auth } = await build({ auth: withApple() })
      cleanup = () => repository.close()
      const link = async (email: string) => {
        const { headers, response } = await auth.api.signUpEmail({
          body: { email, password: 'password1234', name: 'Member' },
          returnHeaders: true,
        })
        const context = await auth.$context
        await context.internalAdapter.createAccount({
          userId: response.user.id,
          providerId: 'apple',
          accountId: `apple-${email}`,
          refreshToken: await setTokenUtil(`refresh-${email}`, context as unknown as AuthContext),
        })
        return cookieHeaders(headers)
      }

      await auth.manageAccount.unlinkAccount({ headers: await link('first@example.com'), providerId: 'apple' })
      reachable = false
      await auth.manageAccount.unlinkAccount({ headers: await link('second@example.com'), providerId: 'apple' })

      expect(revoked).toEqual(['refresh-first@example.com'])
      expect(await repository.database.select().from(account).where(eq(account.providerId, 'apple')).all()).toEqual([])
    })
  })

  it('only allows different-email identities through explicit account linking', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const context = await auth.$context

    expect(context.options.account).toMatchObject({
      encryptOAuthTokens: true,
      accountLinking: {
        disableImplicitLinking: true,
        allowDifferentEmails: true,
      },
    })
  })

  it('keeps sessions for 30 days and refreshes them daily', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    expect((await auth.$context).options.session).toMatchObject({ expiresIn: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 })
  })

  it('keeps a new account name within the limit', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    await auth.api.signUpEmail({
      body: { email: 'long@example.com', password: 'password1234', name: 'a'.repeat(MAX_USER_NAME_LENGTH * 10) },
    })
    expect((await repository.database.select({ name: user.name }).from(user).get())?.name).toHaveLength(MAX_USER_NAME_LENGTH)
  })

  it('keeps a renamed account within the limit', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'rename@example.com', password: 'password1234', name: 'Short' },
      returnHeaders: true,
    })
    await auth.api.updateUser({ body: { name: 'a'.repeat(MAX_USER_NAME_LENGTH * 10) }, headers: cookieHeaders(headers) })
    expect((await repository.database.select({ name: user.name }).from(user).get())?.name).toHaveLength(MAX_USER_NAME_LENGTH)
  })

  it('requires eight-character passwords for account creation', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    await expect(auth.api.signUpEmail({ body: { email: 'short@example.com', password: '1234567', name: 'Short' } })).rejects.toMatchObject({
      status: 'BAD_REQUEST',
    })
    await expect(auth.api.signUpEmail({ body: { email: 'valid@example.com', password: '12345678', name: 'Valid' } })).resolves.toBeTruthy()
  })

  it('supports optional authenticator-app verification after password sign-in', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'secure@example.com', password: 'password1234', name: 'Secure' },
      returnHeaders: true,
    })
    const sessionHeaders = cookieHeaders(headers)
    const enrollment = await auth.api.enableTwoFactor({
      body: { method: 'totp', password: 'password1234' },
      headers: sessionHeaders,
      returnHeaders: true,
    })
    if (enrollment.response.method !== 'totp') throw new Error('expected a TOTP enrollment')
    const encodedSecret = new URL(enrollment.response.totpURI).searchParams.get('secret')
    expect(encodedSecret).toBeTruthy()
    expect(enrollment.response.backupCodes).not.toHaveLength(0)

    const setupCode = await auth.api.generateTOTP({ body: { secret: decodeBase32(encodedSecret!) } })
    const enrollmentHeaders = mergeCookieHeaders(sessionHeaders, enrollment.headers)
    await auth.api.verifyTOTP({ body: { code: setupCode.code }, headers: enrollmentHeaders })

    const signedIn = await auth.api.signInEmail({
      body: { email: 'secure@example.com', password: 'password1234' },
      returnHeaders: true,
    })
    expect(signedIn.response).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: expect.arrayContaining(['totp']) })
    const challengeHeaders = cookieHeaders(signedIn.headers)
    expect(await auth.api.getSession({ headers: challengeHeaders })).toBeNull()

    const verified = await auth.api.verifyBackupCode({
      body: { code: enrollment.response.backupCodes[0] },
      headers: challengeHeaders,
      returnHeaders: true,
    })
    expect(await auth.api.getSession({ headers: cookieHeaders(verified.headers) })).toMatchObject({
      user: { email: 'secure@example.com', twoFactorEnabled: true },
    })
  })

  it('supports password-disabled authentication configurations', async () => {
    const { repository } = await build()
    cleanup = () => repository.close()
    const auth = createAuth(repository.database, SECRET, {
      auth: {
        password: false,
        passwordReset: false,
        socialProviders: ['google'],
        google: { enabled: true, clientId: 'client-id', clientSecret: 'client-secret' },
      },
    })
    await expect(
      auth.api.signUpEmail({ body: { email: 'user@example.com', password: 'password1234', name: 'User' } }),
    ).rejects.toMatchObject({
      status: 'BAD_REQUEST',
    })
  })

  it('starts OpenID Connect sign-in from the issuer discovery document and blocks it until enabled', async () => {
    const issuer = 'https://auth.example.com/application/o/stlquest'
    const discovery = {
      issuer: `${issuer}/`,
      authorization_endpoint: 'https://auth.example.com/application/o/authorize/',
      token_endpoint: 'https://auth.example.com/application/o/token/',
      userinfo_endpoint: 'https://auth.example.com/application/o/userinfo/',
      jwks_uri: `${issuer}/jwks/`,
      id_token_signing_alg_values_supported: ['RS256'],
    }
    const requested: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requested.push(input instanceof Request ? input.url : String(input))
        return Response.json(discovery)
      }),
    )
    const repositories: DrizzleRepository[] = []
    cleanup = () => {
      vi.unstubAllGlobals()
      for (const repository of repositories) void repository.close()
    }
    const oidc = {
      enabled: true,
      clientId: 'oidc-id',
      clientSecret: 'oidc-secret',
      issuer,
      scopes: ['openid', 'email', 'profile'],
      name: 'Authentik',
    }
    const signIn = async (socialProviders: AuthAdapterConfig['socialProviders']) => {
      const { repository, auth } = await build({ auth: { password: true, passwordReset: true, socialProviders, oidc } })
      repositories.push(repository)
      return auth.api.signInSocial({ body: { provider: 'oidc', callbackURL: '/' } })
    }

    const started = await signIn(['oidc'])
    const url = new URL(started.url!)
    expect(requested).toContain(`${issuer}/.well-known/openid-configuration`)
    expect(`${url.origin}${url.pathname}`).toBe(discovery.authorization_endpoint)
    expect(url.searchParams.get('client_id')).toBe('oidc-id')
    expect(url.searchParams.get('scope')).toBe('openid email profile')
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/callback\/oidc$/)
    await expect(signIn([])).rejects.toMatchObject({ status: 'FORBIDDEN' })
  })

  it('sends the forwarded public origin as the OpenID Connect redirect URI', async () => {
    const issuer = 'https://auth.example.com'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ['RS256'],
        }),
      ),
    )
    const { repository, auth } = await build({
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['oidc'],
        oidc: { enabled: true, clientId: 'oidc-id', clientSecret: 'oidc-secret', issuer, scopes: ['openid'], name: 'SSO' },
      },
    })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    const response = await auth.handler(
      new Request('http://print.example.com/api/auth/sign-in/social', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: 'print.example.com',
          origin: 'https://print.example.com',
          'x-forwarded-proto': 'https',
        },
        body: JSON.stringify({ provider: 'oidc', callbackURL: '/' }),
      }),
    )

    expect(response.status).toBe(200)
    const { url } = (await response.json()) as { url: string }
    expect(new URL(url).searchParams.get('redirect_uri')).toBe('https://print.example.com/api/auth/callback/oidc')
  })

  it('keeps other sign-in methods working when OpenID Connect discovery hangs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => await new Promise<Response>(() => {})),
    )
    const { repository, auth } = await build({
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['oidc'],
        oidc: {
          enabled: true,
          clientId: 'oidc-id',
          clientSecret: 'oidc-secret',
          issuer: 'https://hanging.example.com',
          scopes: ['openid'],
          name: 'SSO',
        },
      },
    })
    cleanup = () => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      void repository.close()
    }

    const signUp = auth.api.signUpEmail({ body: { email: 'alice@example.com', password: 'password1234', name: 'Alice' } })
    await vi.advanceTimersByTimeAsync(OIDC_DISCOVERY_TIMEOUT_MS)

    await expect(signUp).resolves.toMatchObject({ user: { email: 'alice@example.com' } })
  })

  it('skips OpenID Connect sign-in when discovery names a different issuer', async () => {
    const issuer = 'https://auth.example.com'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          issuer: 'https://evil.example.com',
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ['RS256'],
        }),
      ),
    )
    const { repository, auth } = await build({
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['oidc'],
        oidc: { enabled: true, clientId: 'oidc-id', clientSecret: 'oidc-secret', issuer, scopes: ['openid'], name: 'SSO' },
      },
    })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    await expect(auth.api.signInSocial({ body: { provider: 'oidc', callbackURL: '/' } })).rejects.toMatchObject({ status: 'NOT_FOUND' })
  })

  it('keeps a failed startup discovery disabled when a later response names another issuer', async () => {
    const issuer = 'https://auth.example.com'
    const discover = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockImplementation(async () =>
        Response.json({
          issuer: 'https://different.example.com',
          authorization_endpoint: 'https://different.example.com/authorize',
          token_endpoint: 'https://different.example.com/token',
          jwks_uri: 'https://different.example.com/jwks',
          id_token_signing_alg_values_supported: ['RS256'],
        }),
      )
    vi.stubGlobal('fetch', discover)
    const { repository, auth } = await build({
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['oidc'],
        oidc: { enabled: true, clientId: 'oidc-id', clientSecret: 'oidc-secret', issuer, scopes: ['openid'], name: 'SSO' },
      },
    })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    await auth.$context
    await expect(auth.api.signInSocial({ body: { provider: 'oidc', callbackURL: '/' } })).rejects.toMatchObject({ status: 'NOT_FOUND' })
  })

  it('does not sign in with an OpenID Connect link created under a previous issuer', async () => {
    const { repository, oldIssuer, newIssuer, signIn } = await oidcLinkUnderPreviousIssuer()
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    expect(await signIn(oldIssuer, { sub: '1', email: 'other@example.com' })).toBe('alice@example.com')
    expect(await signIn(newIssuer, { sub: '1', email: 'alice@example.com' })).toBeUndefined()
  })

  it('creates an account from an OpenID Connect sign-in by default', async () => {
    const { repository, oldIssuer, signIn } = await oidcLinkUnderPreviousIssuer()
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }
    expect(await signIn(oldIssuer, { sub: '9', email: 'stranger@example.com' })).toBe('stranger@example.com')
    expect(await repository.countUsers()).toBe(2)
  })

  it('keeps existing OIDC sign-in working while account creation is disabled', async () => {
    const { repository, oldIssuer, signIn } = await oidcLinkUnderPreviousIssuer({ oidcAllowSignup: false })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }
    expect(await signIn(oldIssuer, { sub: '1', email: 'alice@example.com' })).toBe('alice@example.com')
    expect(await signIn(oldIssuer, { sub: '9', email: 'stranger@example.com' })).toBeUndefined()
    expect(await signIn(oldIssuer, { sub: '9', email: 'stranger@example.com' }, true)).toBeUndefined()
    expect(await repository.countUsers()).toBe(1)
  })

  it('creates the first account through OpenID Connect sign-up while account creation is disabled', async () => {
    const { repository, oldIssuer, signIn } = await oidcLinkUnderPreviousIssuer({ oidcAllowSignup: false, freshInstall: true })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }
    expect(await signIn(oldIssuer, { sub: '1', email: 'first@example.com' }, true)).toBe('first@example.com')
  })

  it('respects closed self-signup for OpenID Connect sign-in', async () => {
    const { repository, oldIssuer, signIn } = await oidcLinkUnderPreviousIssuer({ selfSignup: false })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }
    expect(await signIn(oldIssuer, { sub: '9', email: 'stranger@example.com' })).toBeUndefined()
    expect(await repository.countUsers()).toBe(1)
  })

  it('creates an account from an OpenID Connect sign-up while self-signup is on', async () => {
    const { repository, oldIssuer, signIn } = await oidcLinkUnderPreviousIssuer()
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    expect(await signIn(oldIssuer, { sub: '9', email: 'stranger@example.com' }, true)).toBe('stranger@example.com')
  })

  it('rejects an uninvited OpenID Connect sign-up when self-signup is off', async () => {
    const { repository, oldIssuer, signIn } = await oidcLinkUnderPreviousIssuer({ selfSignup: false })
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    await signIn(oldIssuer, { sub: '9', email: 'stranger@example.com' }, true)

    expect(await repository.countUsers()).toBe(1)
  })

  it('does not list an OpenID Connect link created under a previous issuer', async () => {
    const { repository, session, newIssuer } = await oidcLinkUnderPreviousIssuer()
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    expect(await newIssuer.manageAccount.linkedProviders(session)).toEqual(['credential'])
  })

  it('unlinks the current OpenID Connect link before one created under a previous issuer', async () => {
    const { repository, session, newIssuer, link } = await oidcLinkUnderPreviousIssuer()
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }
    await link(newIssuer, '2')

    await newIssuer.manageAccount.unlinkAccount({ headers: session, providerId: 'oidc' })

    expect(await newIssuer.manageAccount.linkedProviders(session)).toEqual(['credential'])
  })

  it('does not let an OpenID Connect link created under a previous issuer replace the last password', async () => {
    const { repository, session, newIssuer } = await oidcLinkUnderPreviousIssuer()
    cleanup = () => {
      vi.unstubAllGlobals()
      void repository.close()
    }

    await expect(newIssuer.manageAccount.unlinkAccount({ headers: session, providerId: 'credential' })).rejects.toMatchObject({
      message: 'cannot remove the last enabled sign-in method',
    })
  })

  it('requires a configured origin for password reset email', async () => {
    const { repository } = await build()
    cleanup = () => repository.close()
    const email = { send: vi.fn(), verify: vi.fn() }
    const auth = createAuth(repository.database, SECRET, { email })
    await expect(auth.api.requestPasswordReset({ body: { email: 'user@example.com' } })).rejects.toMatchObject({ status: 'BAD_REQUEST' })
  })

  it.each([
    ['list-members', 'GET'],
    ['get-full-organization', 'GET'],
    ['delete', 'POST'],
  ])('keeps organization %s internal', async (path, method) => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    expect((await auth.handler(new Request('http://localhost/api/auth/organization/' + path, { method }))).status).toBe(404)
  })

  it('delivers password reset messages through the email adapter', async () => {
    const { repository } = await build()
    cleanup = () => repository.close()
    const messages: EmailMessage[] = []
    const email = {
      send: async (message: EmailMessage) => void messages.push(message),
      verify: async () => undefined,
    } as EmailDelivery
    const auth = createAuth(repository.database, SECRET, { email, baseURL: 'http://localhost' })
    await auth.api.signUpEmail({ body: { email: 'user@example.com', password: 'password1234', name: 'User' } })

    await auth.api.requestPasswordReset({
      body: { email: 'user@example.com', redirectTo: 'http://localhost/reset-password' },
      headers: new Headers({ origin: 'http://localhost' }),
    })

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ to: 'user@example.com', subject: 'Reset your STL Quest password' })
    expect(messages[0].text).toContain('/reset-password/')
  })

  it('writes the password reset message in the account’s chosen language', async () => {
    const { repository } = await build()
    cleanup = () => repository.close()
    const messages: EmailMessage[] = []
    const email = {
      send: async (message: EmailMessage) => void messages.push(message),
      verify: async () => undefined,
    } as EmailDelivery
    const auth = createAuth(repository.database, SECRET, { email, baseURL: 'http://localhost' })
    const created = await auth.api.signUpEmail({ body: { email: 'user@example.com', password: 'password1234', name: 'User' } })
    await repository.setUserLocale(created.user.id, 'fr')

    await auth.api.requestPasswordReset({
      body: { email: 'user@example.com', redirectTo: 'http://localhost/reset-password' },
      headers: new Headers({ origin: 'http://localhost' }),
    })

    expect(messages[0]).toMatchObject({ subject: 'Réinitialisez votre mot de passe STL Quest' })
  })

  it('uses the configured base URL for hosted password reset links', async () => {
    const { repository } = await build()
    cleanup = () => repository.close()
    const messages: EmailMessage[] = []
    const email = {
      send: async (message: EmailMessage) => void messages.push(message),
      verify: async () => undefined,
    } as EmailDelivery
    const auth = createAuth(repository.database, SECRET, {
      email,
      baseURL: 'https://cloud.stlquest.example',
    })
    await auth.api.signUpEmail({ body: { email: 'user@example.com', password: 'password1234', name: 'User' } })

    await auth.api.requestPasswordReset({
      body: { email: 'user@example.com', redirectTo: 'https://cloud.stlquest.example/reset-password' },
      headers: new Headers({ origin: 'https://cloud.stlquest.example', host: 'attacker.example' }),
    })

    expect(messages[0].text).toContain('https://cloud.stlquest.example/api/auth/reset-password/')
    expect(messages[0].text).not.toContain('attacker.example')
  })

  it('revokes existing sessions after a password reset', async () => {
    const repository = await DrizzleRepository.create(createDatabase(':memory:'))
    cleanup = () => repository.close()
    const messages: EmailMessage[] = []
    const email = {
      send: async (message: EmailMessage) => void messages.push(message),
      verify: async () => undefined,
    } as EmailDelivery
    const auth = createAuth(repository.database, SECRET, { email, baseURL: 'http://localhost' })
    const signedUp = await auth.api.signUpEmail({
      body: { email: 'user@example.com', password: 'password1234', name: 'User' },
      returnHeaders: true,
    })

    await auth.api.requestPasswordReset({
      body: { email: 'user@example.com', redirectTo: 'http://localhost/reset-password' },
      headers: new Headers({ origin: 'http://localhost' }),
    })
    const resetLink = new URL(messages[0].text.match(/https?:\/\/\S+/)![0])
    const callback = await auth.handler(new Request(resetLink))
    const token = new URL(callback.headers.get('location')!, resetLink).searchParams.get('token')!
    await auth.api.resetPassword({ body: { newPassword: 'replacement1234', token } })

    expect(await auth.api.getSession({ headers: cookieHeaders(signedUp.headers) })).toBeNull()
  })

  it('lets a social-only user create a first password for their account email', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'social@example.com', password: 'password1234', name: 'Social' },
      returnHeaders: true,
    })
    const socialUser = cookieHeaders(headers)
    await repository.database
      .update(account)
      .set({ providerId: 'google', accountId: 'google-user', password: null })
      .where(eq(account.providerId, 'credential'))
      .run()

    expect(await auth.api.listUserAccounts({ headers: socialUser })).not.toContainEqual(
      expect.objectContaining({ providerId: 'credential' }),
    )
    await expect(auth.api.enableTwoFactor({ body: {}, headers: socialUser })).resolves.toMatchObject({
      totpURI: expect.any(String),
    })
    await auth.api.setPassword({ body: { newPassword: 'new-password1234' }, headers: socialUser })

    expect(await auth.api.listUserAccounts({ headers: socialUser })).toContainEqual(expect.objectContaining({ providerId: 'credential' }))
    await expect(auth.api.signInEmail({ body: { email: 'social@example.com', password: 'new-password1234' } })).resolves.toBeTruthy()
  })

  it('lets users update their profile and remove password sign-in when another enabled method is linked', async () => {
    const { repository, auth } = await build({
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['google'],
        google: { enabled: true, clientId: 'client-id', clientSecret: 'client-secret' },
      },
    })
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'before@example.com', password: 'password1234', name: 'Before' },
      returnHeaders: true,
    })
    const requestHeaders = cookieHeaders(headers)

    await auth.api.updateUser({ body: { name: 'After' }, headers: requestHeaders })
    await repository.database
      .insert(account)
      .values({
        id: 'google-account',
        accountId: 'google-user',
        providerId: 'google',
        userId: (await repository.database.select({ id: user.id }).from(user).get())!.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .run()
    await auth.manageAccount.unlinkAccount({ providerId: 'credential', headers: requestHeaders })

    expect(await repository.database.select().from(user).get()).toMatchObject({ name: 'After', email: 'before@example.com' })
    expect(await auth.api.listUserAccounts({ headers: requestHeaders })).toEqual([expect.objectContaining({ providerId: 'google' })])
  })

  it('does not remove the last sign-in method', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'only@example.com', password: 'password1234', name: 'Only' },
      returnHeaders: true,
    })

    await expect(auth.manageAccount.unlinkAccount({ providerId: 'credential', headers: cookieHeaders(headers) })).rejects.toMatchObject({
      status: 'BAD_REQUEST',
    })
  })

  it('does not count disabled providers as remaining sign-in methods', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'disabled@example.com', password: 'password1234', name: 'Disabled' },
      returnHeaders: true,
    })
    await repository.database
      .insert(account)
      .values({
        id: 'disabled-google-account',
        accountId: 'google-user',
        providerId: 'google',
        userId: (await repository.database.select({ id: user.id }).from(user).get())!.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .run()

    await expect(auth.manageAccount.unlinkAccount({ providerId: 'credential', headers: cookieHeaders(headers) })).rejects.toMatchObject({
      status: 'BAD_REQUEST',
    })
  })

  it('serializes concurrent sign-in method removals', async () => {
    const { repository, auth } = await build({
      auth: {
        password: true,
        passwordReset: true,
        socialProviders: ['google'],
        google: { enabled: true, clientId: 'client-id', clientSecret: 'client-secret' },
      },
    })
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'concurrent@example.com', password: 'password1234', name: 'Concurrent' },
      returnHeaders: true,
    })
    const requestHeaders = cookieHeaders(headers)
    await repository.database
      .insert(account)
      .values({
        id: 'concurrent-google-account',
        accountId: 'google-user',
        providerId: 'google',
        userId: (await repository.database.select({ id: user.id }).from(user).get())!.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .run()

    const removals = await Promise.allSettled([
      auth.manageAccount.unlinkAccount({ providerId: 'credential', headers: requestHeaders }),
      auth.manageAccount.unlinkAccount({ providerId: 'google', headers: requestHeaders }),
    ])

    expect(removals.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await auth.api.listUserAccounts({ headers: requestHeaders })).toHaveLength(1)
  })

  it.each([false, true])('changes the email after confirmation and preserves emailVerified=%s', async (emailVerified) => {
    const repository = await DrizzleRepository.create(createDatabase(':memory:'))
    cleanup = () => repository.close()
    const messages: EmailMessage[] = []
    const email = {
      send: async (message: EmailMessage) => void messages.push(message),
      verify: async () => undefined,
    } as EmailDelivery
    const auth = createAuth(repository.database, SECRET, { email, baseURL: 'http://localhost' })
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'before@example.com', password: 'password1234', name: 'Before' },
      returnHeaders: true,
    })
    await repository.database.update(user).set({ emailVerified }).where(eq(user.email, 'before@example.com')).run()

    await auth.manageAccount.changeEmail({
      newEmail: 'after@example.com',
      password: 'password1234',
      headers: cookieHeaders(headers),
    })

    expect(await repository.database.select().from(user).get()).toMatchObject({ email: 'before@example.com' })
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ to: 'after@example.com', subject: 'Verify your STL Quest email address' })
    expect(messages[0].text).toContain('/verify-email?token=')

    const verificationURL = new URL(messages[0].text.match(/https?:\/\/\S+/)![0])
    const response = await auth.handler(new Request(verificationURL))

    expect(response.headers.get('location')).toBe('/account')
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await repository.database.select().from(user).get()).toMatchObject({ email: 'after@example.com', emailVerified })
    await expect(auth.api.signInEmail({ body: { email: 'after@example.com', password: 'password1234' } })).resolves.toMatchObject({
      user: { email: 'after@example.com' },
    })
  })

  it('requires the current password before sending an email-change link', async () => {
    const repository = await DrizzleRepository.create(createDatabase(':memory:'))
    cleanup = () => repository.close()
    const messages: EmailMessage[] = []
    const email = {
      send: async (message: EmailMessage) => void messages.push(message),
      verify: async () => undefined,
    } as EmailDelivery
    const auth = createAuth(repository.database, SECRET, { email, baseURL: 'http://localhost' })
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'before@example.com', password: 'password1234', name: 'Before' },
      returnHeaders: true,
    })

    await expect(
      auth.manageAccount.changeEmail({
        newEmail: 'attacker@example.com',
        password: 'wrong-password',
        headers: cookieHeaders(headers),
      }),
    ).rejects.toMatchObject({ status: 'BAD_REQUEST' })

    expect(messages).toHaveLength(0)
    expect(await repository.database.select().from(user).get()).toMatchObject({ email: 'before@example.com' })
  })

  it('gives the first self-hosted sign-up the super admin role and keeps sign-up open', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    const { headers } = await auth.api.signUpEmail({
      body: { email: 'first@example.com', password: 'password1234', name: 'First' },
      returnHeaders: true,
    })
    const session = await auth.api.getSession({ headers: cookieHeaders(headers) })
    expect(session?.user).toMatchObject({ email: 'first@example.com', role: 'super_admin' })

    const second = await auth.api.signUpEmail({
      body: { email: 'second@example.com', password: 'password1234', name: 'Second' },
    })
    expect(second.user).toMatchObject({ email: 'second@example.com', role: 'requester' })
    expect(await repository.countUsers()).toBe(2)
  })

  it('assigns exactly one super admin across concurrent first sign-ups', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    await Promise.all([
      auth.api.signUpEmail({ body: { email: 'first@example.com', password: 'password1234', name: 'First' } }),
      auth.api.signUpEmail({ body: { email: 'second@example.com', password: 'password1234', name: 'Second' } }),
    ])

    expect((await listAccounts(repository)).filter((entry) => entry.role === 'super_admin')).toHaveLength(1)
  })

  it('lets the first account sign up when self-signup is off, then rejects uninvited sign-ups', async () => {
    const { repository, auth } = await build({ selfSignup: false })
    cleanup = () => repository.close()

    await auth.api.signUpEmail({ body: { email: 'first@example.com', password: 'password1234', name: 'First' } })
    expect(await listAccounts(repository)).toMatchObject([{ email: 'first@example.com', role: 'super_admin' }])

    await expect(
      auth.api.signUpEmail({ body: { email: 'stranger@example.com', password: 'password1234', name: 'Stranger' } }),
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
    await expect(
      withAuthInvite('unknown-token', () =>
        auth.api.signUpEmail({ body: { email: 'guesser@example.com', password: 'password1234', name: 'Guesser' } }),
      ),
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
    expect(await repository.countUsers()).toBe(1)
  })

  it('accepts invited sign-ups when self-signup is off', async () => {
    const { repository, auth } = await build({ selfSignup: false })
    cleanup = () => repository.close()
    await auth.api.signUpEmail({ body: { email: 'op@example.com', password: 'password1234', name: 'Op' } })
    await repository.createInvite({
      id: 'inv-closed',
      tokenHash: hashToken('closed-token'),
      role: 'requester',
      recipientEmail: 'customer@example.com',
      expiresAt: Date.now() + 60_000,
    })

    await expect(
      withAuthInvite('closed-token', () =>
        auth.api.signUpEmail({ body: { email: 'wrong@example.com', password: 'password1234', name: 'Wrong' } }),
      ),
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })

    const invited = await withAuthInvite('closed-token', () =>
      auth.api.signUpEmail({ body: { email: 'Customer@example.com', password: 'password1234', name: 'Customer' } }),
    )
    expect(await repository.listWorkspacesForUser(invited.user.id)).toEqual([
      expect.objectContaining({ id: 'test-workspace', role: 'member' }),
    ])

    await expect(
      withAuthInvite('closed-token', () =>
        auth.api.signUpEmail({ body: { email: 'customer2@example.com', password: 'password1234', name: 'Tailgater' } }),
      ),
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
    expect(await repository.countUsers()).toBe(2)
  })

  it('rejects uninvited social account creation when self-signup is off', async () => {
    const { repository, auth } = await build({ selfSignup: false })
    cleanup = () => repository.close()
    await auth.api.signUpEmail({ body: { email: 'op@example.com', password: 'password1234', name: 'Op' } })
    const { internalAdapter } = await auth.$context
    const google = { method: 'oauth', oauth: { providerId: 'google' } }
    await repository.createInvite({
      id: 'inv-social',
      tokenHash: hashToken('social-token'),
      role: 'requester',
      expiresAt: Date.now() + 60_000,
    })

    await expect(
      internalAdapter.createUser({ email: 'social@example.com', name: 'Social', emailVerified: true }, google),
    ).rejects.toMatchObject({
      status: 'FORBIDDEN',
    })
    const invited = await withAuthInvite('social-token', () =>
      internalAdapter.createUser({ email: 'invited@example.com', name: 'Invited', emailVerified: true }, google),
    )
    expect(invited).toMatchObject({ email: 'invited@example.com', role: 'requester' })
  })

  it('lets super admins create users when self-signup is off', async () => {
    const { repository, auth } = await build({ selfSignup: false })
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })

    await createUser(auth, {
      body: { email: 'maker@example.com', password: 'password1234', name: 'Maker', role: 'requester' },
      headers: cookieHeaders(headers),
    })
    expect(await repository.countUsers()).toBe(2)
  })

  it('lets super admins create users with roles, but not requesters', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })
    const superAdminHeaders = cookieHeaders(headers)
    await createUser(auth, {
      body: { email: 'maker@example.com', password: 'password1234', name: 'Maker', role: 'requester' },
      headers: superAdminHeaders,
    })
    expect(await listAccounts(repository)).toMatchObject([
      { email: 'op@example.com', role: 'super_admin' },
      { email: 'maker@example.com', role: 'requester' },
    ])

    const { headers: makerHeaders } = await auth.api.signInEmail({
      body: { email: 'maker@example.com', password: 'password1234' },
      returnHeaders: true,
    })
    await expect(
      auth.api.createUser({
        body: { email: 'sneak@example.com', password: 'password1234', name: 'Sneak', role: 'super_admin' },
        headers: cookieHeaders(makerHeaders),
      }),
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
  })

  it('runs request cleanup before a super admin deletes an account', async () => {
    let cleanedUserId: string | undefined
    const { repository, auth } = await build({
      onUserDeleting: async (userId) => {
        cleanedUserId = userId
        for (const request of (await repository.queryRequests({ ownerUserId: userId })).requests) await repository.deleteRequest(request.id)
      },
    })
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })
    const superAdminHeaders = cookieHeaders(headers)
    const created = await createUser(auth, {
      body: { email: 'maker@example.com', password: 'password1234', name: 'Maker', role: 'requester' },
      headers: superAdminHeaders,
    })
    const requestId = await repository.createRequest({
      name: 'Model',
      fileName: 'model.stl',
      filePath: 'todo/model.stl',
      quantity: 1,
      ownerUserId: created.user.id,
    })

    await auth.api.removeUser({ body: { userId: created.user.id }, headers: superAdminHeaders })

    expect(cleanedUserId).toBe(created.user.id)
    expect(await repository.getRequest(requestId)).toBeUndefined()
    expect(listAccounts(repository)).not.toContainEqual(expect.objectContaining({ id: created.user.id }))
  })

  it('aborts account deletion when request cleanup fails', async () => {
    const { repository, auth } = await build({ onUserDeleting: async () => Promise.reject(new Error('storage unavailable')) })
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })
    const superAdminHeaders = cookieHeaders(headers)
    const created = await createUser(auth, {
      body: { email: 'maker@example.com', password: 'password1234', name: 'Maker', role: 'requester' },
      headers: superAdminHeaders,
    })

    await expect(auth.api.removeUser({ body: { userId: created.user.id }, headers: superAdminHeaders })).rejects.toThrow(
      'storage unavailable',
    )

    expect(await listAccounts(repository)).toContainEqual(expect.objectContaining({ id: created.user.id }))
  })

  it('super-admin-set passwords plus session revocation lock out old sessions', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })
    const superAdminHeaders = cookieHeaders(headers)
    const created = await createUser(auth, {
      body: { email: 'maker@example.com', password: 'first-password', name: 'Maker', role: 'requester' },
      headers: superAdminHeaders,
    })

    const { headers: makerHeaders } = await auth.api.signInEmail({
      body: { email: 'maker@example.com', password: 'first-password' },
      returnHeaders: true,
    })
    const makerSession = cookieHeaders(makerHeaders)
    expect(await auth.api.getSession({ headers: makerSession })).not.toBeNull()

    await auth.api.setUserPassword({ body: { userId: created.user.id, newPassword: 'second-password' }, headers: superAdminHeaders })
    await auth.api.revokeUserSessions({ body: { userId: created.user.id }, headers: superAdminHeaders })

    expect(await auth.api.getSession({ headers: makerSession })).toBeNull()
    await expect(auth.api.signInEmail({ body: { email: 'maker@example.com', password: 'first-password' } })).rejects.toMatchObject({
      status: 'UNAUTHORIZED',
    })
    await expect(auth.api.signInEmail({ body: { email: 'maker@example.com', password: 'second-password' } })).resolves.toBeTruthy()
  })

  it('lets super admins promote requesters, but not requesters', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })
    const superAdminHeaders = cookieHeaders(headers)
    const created = await createUser(auth, {
      body: { email: 'maker@example.com', password: 'password1234', name: 'Maker', role: 'requester' },
      headers: superAdminHeaders,
    })
    const other = await createUser(auth, {
      body: { email: 'other@example.com', password: 'password1234', name: 'Other', role: 'requester' },
      headers: superAdminHeaders,
    })

    await auth.api.setRole({ body: { userId: created.user.id, role: 'super_admin' }, headers: superAdminHeaders })
    expect(await listAccounts(repository)).toContainEqual(expect.objectContaining({ email: 'maker@example.com', role: 'super_admin' }))

    const { headers: otherHeaders } = await auth.api.signInEmail({
      body: { email: 'other@example.com', password: 'password1234' },
      returnHeaders: true,
    })
    await expect(
      auth.api.setRole({ body: { userId: other.user.id, role: 'super_admin' }, headers: cookieHeaders(otherHeaders) }),
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
  })

  it('lets super admins impersonate any user and return to their own session', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()

    const { headers } = await auth.api.signUpEmail({
      body: { email: 'op@example.com', password: 'password1234', name: 'Op' },
      returnHeaders: true,
    })
    const superAdminHeaders = cookieHeaders(headers)
    const created = await createUser(auth, {
      body: { email: 'other-super-admin@example.com', password: 'password1234', name: 'Other Super Admin', role: 'super_admin' },
      headers: superAdminHeaders,
    })

    const impersonated = await auth.api.impersonateUser({
      body: { userId: created.user.id },
      headers: superAdminHeaders,
      returnHeaders: true,
    })
    const impersonatedHeaders = mergeCookieHeaders(superAdminHeaders, impersonated.headers)
    expect(await auth.api.getSession({ headers: impersonatedHeaders })).toMatchObject({
      session: { impersonatedBy: expect.any(String) },
      user: { email: 'other-super-admin@example.com', role: 'super_admin' },
    })

    const stopped = await auth.api.stopImpersonating({ headers: impersonatedHeaders, returnHeaders: true })
    const restoredHeaders = mergeCookieHeaders(impersonatedHeaders, stopped.headers)
    expect(await auth.api.getSession({ headers: restoredHeaders })).toMatchObject({
      session: { impersonatedBy: null },
      user: { email: 'op@example.com', role: 'super_admin' },
    })
  })

  it('limits workspace renames to the workspace name length', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const ownerHeaders = cookieHeaders(headers)
    const session = await auth.api.getSession({ headers: ownerHeaders })
    const workspace = (await repository.ensurePersonalWorkspace(session!.user))!
    const rename = (name: string) =>
      auth.api.updateOrganization({ body: { organizationId: workspace.id, data: { name } }, headers: ownerHeaders })

    await expect(rename('x'.repeat(MAX_WORKSPACE_NAME_LENGTH + 1))).rejects.toMatchObject({ status: 'BAD_REQUEST' })
    await expect(rename('x'.repeat(MAX_WORKSPACE_NAME_LENGTH))).resolves.toMatchObject({ name: 'x'.repeat(MAX_WORKSPACE_NAME_LENGTH) })
  })

  it('uses a valid invite once without creating another workspace for the new member', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    await auth.api.signUpEmail({ body: { email: 'op@example.com', password: 'password1234', name: 'Op' } })

    await repository.createInvite({
      id: 'inv-1',
      tokenHash: hashToken('good-token'),
      role: 'requester',
      recipientEmail: 'customer@example.com',
      expiresAt: Date.now() + 60_000,
    })
    const stranger = await withAuthInvite('wrong-token', () =>
      auth.api.signUpEmail({ body: { email: 'stranger@example.com', password: 'password1234', name: 'Stranger' } }),
    )
    expect(await repository.listWorkspacesForUser(stranger.user.id)).toEqual([])

    const wrongRecipient = await withAuthInvite('good-token', () =>
      auth.api.signUpEmail({ body: { email: 'wrong@example.com', password: 'password1234', name: 'Wrong' } }),
    )
    expect(await repository.listWorkspacesForUser(wrongRecipient.user.id)).toEqual([])
    expect((await repository.findInvite(hashToken('good-token')))?.usedAt).toBeUndefined()

    const { headers } = await withAuthInvite('good-token', () =>
      auth.api.signUpEmail({
        body: { email: 'customer@example.com', password: 'password1234', name: 'Customer' },
        returnHeaders: true,
      }),
    )
    const session = await auth.api.getSession({ headers: cookieHeaders(headers) })
    expect(session?.user).toMatchObject({ email: 'customer@example.com', role: 'requester' })
    expect(await repository.ensurePersonalWorkspace(session!.user)).toBeUndefined()
    expect(await repository.listWorkspacesForUser(session!.user.id)).toEqual([
      expect.objectContaining({ id: 'test-workspace', role: 'member' }),
    ])

    const tailgater = await withAuthInvite('good-token', () =>
      auth.api.signUpEmail({ body: { email: 'tailgater@example.com', password: 'password1234', name: 'Tailgater' } }),
    )
    expect(await repository.listWorkspacesForUser(tailgater.user.id)).toEqual([])

    await repository.createInvite({ id: 'inv-2', tokenHash: hashToken('expired-token'), role: 'requester', expiresAt: Date.now() - 1 })
    const late = await withAuthInvite('expired-token', () =>
      auth.api.signUpEmail({ body: { email: 'late@example.com', password: 'password1234', name: 'Late' } }),
    )
    expect(await repository.listWorkspacesForUser(late.user.id)).toEqual([])

    await repository.createInvite({ id: 'inv-3', tokenHash: hashToken('revoked-token'), role: 'requester', expiresAt: Date.now() + 60_000 })
    await repository.deleteInvite('inv-3')
    const revoked = await withAuthInvite('revoked-token', () =>
      auth.api.signUpEmail({ body: { email: 'revoked@example.com', password: 'password1234', name: 'Revoked' } }),
    )
    expect(await repository.listWorkspacesForUser(revoked.user.id)).toEqual([])

    expect(await repository.countUsers()).toBe(7)
  })

  it('keeps an existing membershipless account in the workspace it joins', async () => {
    const { repository, auth } = await build()
    cleanup = () => repository.close()
    const { user: existingUser } = await auth.api.signUpEmail({
      body: { email: 'existing@example.com', password: 'password1234', name: 'Existing' },
    })
    await repository.createInvite({
      id: 'inv-existing',
      tokenHash: hashToken('existing-token'),
      role: 'requester',
      expiresAt: Date.now() + 60_000,
    })

    await repository.acceptInviteForUser(hashToken('existing-token'), Date.now(), existingUser)
    await repository.ensurePersonalWorkspace(existingUser)

    expect(await repository.listWorkspacesForUser(existingUser.id)).toEqual([
      expect.objectContaining({ id: 'test-workspace', role: 'member' }),
    ])
  })

  it('does not let a used invite be revoked back to unused', async () => {
    const { repository } = await build()
    cleanup = () => repository.close()
    await repository.createInvite({ id: 'inv-used', tokenHash: hashToken('token-a'), role: 'requester', expiresAt: Date.now() + 60_000 })
    expect(await repository.claimInvite(hashToken('token-a'), Date.now())).toBeTruthy()
    await repository.deleteInvite('inv-used')
    expect((await repository.findInvite(hashToken('token-a')))?.usedAt).toBeTruthy()
  })
})

describe('auth under a base path', () => {
  afterEach(() => vi.unstubAllEnvs())

  async function signUpUnder(prefix: string) {
    vi.stubEnv('BASE_PATH', prefix)
    const { repository, auth } = await build()
    const response = await auth.handler(
      new Request(`http://localhost${prefix}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ email: 'user@example.com', password: 'password1234', name: 'User' }),
      }),
    )
    await repository.close()
    return response
  }

  it('serves its routes under the base path', async () => {
    expect((await signUpUnder('/stlquest')).status).toBe(200)
  })

  it('scopes its cookies to the base path', async () => {
    const paths = (await signUpUnder('/stlquest')).headers.getSetCookie().map((cookie) => /Path=([^;]+)/.exec(cookie)?.[1])
    expect(new Set(paths)).toEqual(new Set(['/stlquest']))
  })
})
