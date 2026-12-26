import argon2 from 'argon2'
import { betterAuth, type AuthContext } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api'
import { decryptOAuthToken } from 'better-auth/oauth2'
import { admin as superAdminPlugin, genericOAuth, organization, twoFactor } from 'better-auth/plugins'
import PQueue from 'p-queue'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { STLQuestDatabase } from '../db'
import { databaseProvider } from '../db/connection'
import { account as accountTable, schema, user as userTable } from '../db/schema'
import { accessControl, accessRoles } from '../authAccess'
import {
  linkedAccountActive,
  oidcAccountId,
  oidcDiscoveryUrl,
  oidcIssuerMatches,
  type AppleProviderConfig,
  type AuthAdapterConfig,
  type OidcProviderConfig,
} from '../core/auth'
import { mobileAppId } from '../contracts/appLinks'
import { boundedUserName, normalizeEmail } from '../core/identity'
import { MAX_WORKSPACE_NAME_LENGTH } from '../core/workspaces'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../core/security'
import type { Invite, Telemetry } from '../core/types'
import { logAuthMessage } from './authLogger'
import type { EmailDelivery } from '../adapters/email'
import { APPLE_AUTH_ORIGIN, appleClientSecret, revokeAppleToken, type AppleAccountEvent } from './appleAuth'
import { authInviteToken, authProvisioningAllowed, claimAuthInvite, claimedAuthInvite } from './authInvite'
import { copyRequest } from './copyRequest'
import { hostedDeployment } from './hosted'
import { stripeBillingPlugin } from './billing'
import { OIDC_DISCOVERY_TIMEOUT_MS } from './integrations'
import { nativeAppBinding, type NativeAppBinding } from './nativeAttestation'
import { nativeAuthToken } from './nativeAuthToken'
import { additionalOrigins, publicOrigin, trustedOrigins } from './origins'
import { requestLocale, serverMessages } from './locale'
import { isLocale, messagesFor } from '../core/i18n'
import { appPath, basePath } from '../basePath'

// Every auth call awaits Better Auth's startup, which runs OIDC discovery, so an unreachable or mismatched issuer skips the provider
// until the next restart or settings save. Better Auth verifies ID tokens against the discovered issuer without comparing it to ours.
function oidcPlugin(config: OidcProviderConfig | undefined, allowSignup: boolean) {
  if (!config) return undefined
  const plugin = genericOAuth({
    config: [
      {
        providerId: 'oidc',
        name: config.name,
        discoveryUrl: oidcDiscoveryUrl(config.issuer),
        requireIdTokenVerification: true,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        scopes: config.scopes,
        disableImplicitSignUp: !allowSignup,
        accountSubject: ({ profile }) => (profile.sub ? oidcAccountId(config.issuer, String(profile.sub)) : ''),
        // The CSP cannot list every identity provider's avatar host, so the profile picture is not stored.
        mapProfileToUser: () => ({ image: undefined }),
      },
    ],
  })
  const discover = plugin.init
  plugin.init = async (context) => {
    const timedOut = new Promise<'timeout'>((resolve) => setTimeout(resolve, OIDC_DISCOVERY_TIMEOUT_MS, 'timeout').unref())
    const result = await Promise.race([discover(context), timedOut])
    const unavailable = { context: { socialProviders: context.socialProviders, genericOAuthPendingDiscovery: new Map() } }
    if (result === 'timeout') {
      context.logger.error(`OIDC discovery did not finish within ${OIDC_DISCOVERY_TIMEOUT_MS}ms; the provider is unavailable`)
      return unavailable
    }
    const discovered = result.context.socialProviders.find((provider) => provider.id === 'oidc')
    if (!discovered) return unavailable
    if (!oidcIssuerMatches(config.issuer, discovered.issuer)) {
      context.logger.error(`OIDC discovery names the issuer ${discovered.issuer} instead of ${config.issuer}; the provider is unavailable`)
      return unavailable
    }
    return result
  }
  return plugin
}

// A key that cannot sign leaves Apple unavailable until the next restart or settings save, and never the other sign-in
// methods. Better Auth keeps these options for the life of the auth instance and reads the secret on each request to
// Apple, so the getter signs a fresh one every time.
function appleProvider(config: AppleProviderConfig, onError?: (error: unknown) => void) {
  try {
    appleClientSecret(config)
  } catch (error) {
    onError?.(error)
    // Better Auth leaves out a disabled provider.
    return { clientId: config.clientId, clientSecret: '', enabled: false }
  }
  return {
    clientId: config.clientId,
    get clientSecret() {
      return appleClientSecret(config)
    },
    enabled: true,
    disableImplicitSignUp: true,
  }
}

// Without a configured base URL, Better Auth reads it from the request URL, which is http behind a TLS-terminating proxy.
// Moving the request to the forwarded origin that the origin check already trusts keeps OAuth redirect URIs on the public URL.
function atPublicOrigin(request: Request) {
  const origin = publicOrigin(request)
  const url = new URL(request.url)
  if (origin === url.origin) return request
  return copyRequest(request, `${origin}${url.pathname}${url.search}`, request.headers)
}

type AuthEmailInput = { user: { email: string; locale?: unknown }; url: string }

/** Written in the account's chosen language, else the language of the request that asked for the link. */
function authEmails(delivery: EmailDelivery) {
  const send =
    (copyKey: 'resetPassword' | 'verifyEmail', kind: 'reset-password' | 'verify-email') =>
    async ({ user, url }: AuthEmailInput) => {
      const t = messagesFor(isLocale(user.locale) ? user.locale : requestLocale()).email.auth
      const copy = t[copyKey]
      await delivery.send({
        kind,
        to: user.email,
        subject: copy.subject,
        text: `${copy.text(url)}\n\n${t.expiry}`,
        html: `<p>${escapeHtml(copy.html)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(copy.action)}</a></p><p>${escapeHtml(t.expiry)}</p>`,
      })
    }
  return { sendResetPassword: send('resetPassword', 'reset-password'), sendVerificationEmail: send('verifyEmail', 'verify-email') }
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function passwordFromMutation(path: string, body: unknown) {
  if (!body || typeof body !== 'object') return undefined
  const input = body as Record<string, unknown>
  if (path === '/sign-up/email' || path === '/admin/create-user') return input.password
  if (path === '/change-password' || path === '/reset-password' || path === '/admin/set-user-password') return input.newPassword
  return undefined
}

export function createAuth(
  database: STLQuestDatabase,
  secret: string,
  options?: {
    onUserCreated?: () => void
    onUserDeleting?: (userId: string) => Promise<void>
    claimInvite?: (token: string, email: string) => Promise<Invite | undefined>
    completeInvite?: (id: string, userId: string) => Promise<void>
    selfSignupAllowed?: () => Promise<boolean>
    /** Whether the app may sign people in with a provider through the system browser; off when not given. */
    nativeSocialSignInAllowed?: () => Promise<boolean>
    /** What proves a native sign-in start came from the real app; read from the environment when not given. */
    nativeAppBinding?: NativeAppBinding
    inviteClaimable?: (token: string, email: string) => Promise<boolean>
    auth?: AuthAdapterConfig
    email?: EmailDelivery
    baseURL?: string
    onError?: (error: unknown) => void
    /** Counts what happens to subscriptions; nothing is counted when not given. */
    capture?: Telemetry['capture']
  },
) {
  const accountMutationQueues = new Map<string, PQueue>()
  const auth = options?.auth ?? { password: true, passwordReset: true, socialProviders: [] }
  const email = options?.email
  const emails = email && options?.baseURL ? authEmails(email) : undefined
  const providerOptions = (provider: (typeof auth.socialProviders)[number]) => {
    const config = options?.auth?.[provider]
    return config ? { ...config, enabled: true, disableImplicitSignUp: true } : undefined
  }
  const apple = options?.auth?.apple
  const socialProviders = {
    ...(apple ? { apple: appleProvider(apple, options?.onError) } : {}),
    ...(providerOptions('google') ? { google: providerOptions('google')! } : {}),
    ...(providerOptions('discord') ? { discord: providerOptions('discord')! } : {}),
  }
  const configuredOrigins = options?.baseURL ? additionalOrigins() : trustedOrigins
  const appleCallbackPath = appPath('/api/auth/callback/apple')
  // Apple posts its answer to the callback from its own origin, the one cross-site post Better Auth's origin check lets in.
  const originsFor = (request?: Request) => [
    ...(Array.isArray(configuredOrigins) ? configuredOrigins : configuredOrigins(request)),
    ...(apple && request && new URL(request.url).pathname === appleCallbackPath ? [APPLE_AUTH_ORIGIN] : []),
  ]
  const oidcAllowSignup = options?.auth?.oidcAllowSignup !== false
  const oidc = oidcPlugin(options?.auth?.oidc, oidcAllowSignup)
  const billing = stripeBillingPlugin(options?.capture)
  const claimInitialSuperAdmin = async () => {
    await database.run(sql`
      UPDATE ${userTable}
      SET role = 'super_admin'
      WHERE id = (SELECT id FROM ${userTable} ORDER BY ${userTable.createdAt}, ${userTable.id} LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM ${userTable} WHERE role = 'super_admin')
    `)
  }
  // The first account must always be creatable, so a fresh install never locks itself out.
  const firstAccount = async () => !(await database.select({ id: userTable.id }).from(userTable).limit(1).get())
  const selfSignupOpen = async () => !options?.selfSignupAllowed || (await options.selfSignupAllowed()) || (await firstAccount())
  // Enforced here rather than with the provider's disableSignUp, which would also block the first account and invites.
  const signupOpen = async (context: { path?: string; params?: Record<string, string | undefined> } | null) =>
    !oidcAllowSignup && context?.path === '/callback/:id' && context.params?.id === 'oidc' ? await firstAccount() : await selfSignupOpen()
  const organizations = organization({
    creatorRole: 'owner',
    teams: { enabled: false },
    // Workspaces are created through repository.createWorkspace, which enforces the hosted
    // ownership limit; the plugin's own endpoint would bypass it.
    allowUserToCreateOrganization: false,
    schema: {
      organization: {
        additionalFields: { personalOwnerId: { type: 'string', required: false, input: false } },
      },
    },
  })
  const authInstance = betterAuth({
    database: drizzleAdapter(database, { provider: databaseProvider(database), schema }),
    secret,
    baseURL: options?.baseURL,
    basePath: appPath('/api/auth'),
    // Better Auth skips its origin check under test unless this is set, so tests exercise the check production runs.
    advanced: {
      useSecureCookies: false,
      disableOriginCheck: false,
      // Under a base path the host is shared with other sites, which should not receive the session.
      defaultCookieAttributes: { path: basePath() || '/' },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 120,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-up/email': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 5 },
        '/send-verification-email': { window: 60, max: 5 },
        '/admin/set-user-password': { window: 60, max: 10 },
        // Each Android start costs a Play Integrity decode from a daily quota, and each iOS key one Apple check.
        '/native-auth-token/nonce': { window: 60, max: 10 },
        '/native-auth-token/key': { window: 60, max: 10 },
        '/native-auth-token/start': { window: 60, max: 10 },
        '/native-auth-token/link': { window: 60, max: 10 },
      },
    },
    trustedOrigins: apple ? originsFor : configuredOrigins,
    disabledPaths: ['/change-email', '/unlink-account', ...Object.values(organizations.endpoints).map((endpoint) => endpoint.path)],
    logger: { log: logAuthMessage },
    onAPIError: {
      onError: (error) => {
        if (!isAPIError(error) || error.status === 'INTERNAL_SERVER_ERROR') options?.onError?.(error)
      },
    },
    emailAndPassword: {
      enabled: auth.password,
      revokeSessionsOnPasswordReset: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      password: {
        hash: (password: string) => argon2.hash(password),
        verify: ({ hash, password }: { hash: string; password: string }) => argon2.verify(hash, password),
      },
      ...(emails ? { sendResetPassword: emails.sendResetPassword } : {}),
    },
    emailVerification: emails ? { sendVerificationEmail: emails.sendVerificationEmail } : undefined,
    socialProviders,
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        updateUserInfoOnLink: true,
      },
    },
    session: { expiresIn: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
    user: {
      additionalFields: {
        color: { type: 'string', required: false, input: false },
        locale: { type: 'string', required: false, input: false },
      },
      changeEmail: {
        enabled: Boolean(emails),
        updateEmailWithoutVerification: false,
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            if (authProvisioningAllowed()) return { data: withBoundedName(user) }
            const invite = options?.claimInvite ? await claimAuthInvite(options.claimInvite, normalizeEmail(user.email)) : undefined
            if (!invite && !(await signupOpen(context)))
              throw new APIError('FORBIDDEN', { message: serverMessages().server.auth.signUpClosed })
            return { data: { ...withBoundedName(user), role: 'requester' } }
          },
          after: async (user) => {
            if (!hostedDeployment()) await claimInitialSuperAdmin()
            const invite = claimedAuthInvite()
            if (invite) await options?.completeInvite?.(invite.id, user.id)
            options?.onUserCreated?.()
          },
        },
        update: {
          before: async (user) => ({ data: withBoundedName(user) }),
        },
        delete: {
          before: async (user) => {
            await revokeAppleGrant(user.id, { strict: true })
            await options?.onUserDeleting?.(user.id)
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-in/social' || ctx.path === '/native-auth-token/start') {
          const provider = (ctx.body as { provider?: string } | undefined)?.provider
          if (!provider || !auth.socialProviders.includes(provider as (typeof auth.socialProviders)[number])) {
            throw new APIError('FORBIDDEN', { message: serverMessages().server.auth.socialProviderNotEnabled })
          }
        }
        if (ctx.path === '/sign-up/email' && !(await selfSignupOpen())) {
          const token = authInviteToken()
          const recipient = (ctx.body as { email?: unknown } | undefined)?.email
          const invited = token && typeof recipient === 'string' && (await options?.inviteClaimable?.(token, normalizeEmail(recipient)))
          if (!invited) throw new APIError('FORBIDDEN', { message: serverMessages().server.auth.signUpClosed })
        }
        const password = passwordFromMutation(ctx.path, ctx.body)
        if (typeof password === 'string' && password.length < PASSWORD_MIN_LENGTH) {
          throw new APIError('BAD_REQUEST', { message: serverMessages().server.auth.passwordTooShort(PASSWORD_MIN_LENGTH) })
        }
        if (ctx.path === '/organization/update') {
          const name = (ctx.body as { data?: { name?: unknown } } | undefined)?.data?.name
          if (typeof name === 'string' && name.length > MAX_WORKSPACE_NAME_LENGTH) {
            throw new APIError('BAD_REQUEST', { message: serverMessages().server.workspace.nameTooLong(MAX_WORKSPACE_NAME_LENGTH) })
          }
        }
      }),
    },
    plugins: [
      superAdminPlugin({
        ac: accessControl,
        roles: accessRoles,
        adminRoles: ['super_admin'],
        defaultRole: 'requester',
        allowImpersonatingAdmins: true,
        impersonationSessionDuration: 60 * 60,
      }),
      organizations,
      twoFactor({ issuer: 'STL Quest', allowPasswordless: true }),
      nativeAuthToken({
        allowed: options?.nativeSocialSignInAllowed ?? (async () => false),
        binding: options?.nativeAppBinding ?? nativeAppBinding(),
      }),
      ...(oidc ? [oidc] : []),
      ...(billing ? [billing] : []),
    ],
  })
  const serializeAccountMutation = async <T>(userId: string, mutation: () => Promise<T>) => {
    const queue = accountMutationQueues.get(userId) ?? new PQueue({ concurrency: 1 })
    accountMutationQueues.set(userId, queue)
    return queue.add(mutation).finally(() => {
      if (queue.pending === 0 && queue.size === 0) accountMutationQueues.delete(userId)
    })
  }
  const forgetAppleTokens = async (linkId: string) => {
    await database
      .update(accountTable)
      .set({
        accessToken: null,
        refreshToken: null,
        idToken: null,
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(accountTable.id, linkId))
      .run()
  }
  /**
   * Ends the account's Apple grant at Apple, as Apple asks before an account is deleted, and forgets its tokens once
   * Apple confirms. `strict` refuses when Apple does not confirm, so a deletion never removes the credentials of a grant
   * Apple still holds; removing Apple as a sign-in method goes ahead regardless. A token Apple says this client can never
   * revoke, and every token without Apple's keys, is left to the person's Apple Account settings rather than keeping
   * their account forever.
   */
  const revokeAppleGrant = async (userId: string, { strict }: { strict: boolean }) => {
    const links = await database
      .select({ id: accountTable.id, accessToken: accountTable.accessToken, refreshToken: accountTable.refreshToken })
      .from(accountTable)
      .where(and(eq(accountTable.userId, userId), eq(accountTable.providerId, 'apple')))
      .all()
    for (const link of links) {
      const stored = link.refreshToken ?? link.accessToken
      if (!stored) continue
      const context = await authInstance.$context
      if (!apple) {
        context.logger.warn('Apple is not configured, so an Apple grant was not revoked')
        continue
      }
      try {
        // $context is typed with these exact options, which Better Auth's helpers don't accept in place of the general
        // options type, though they only read the secret and the token-encryption setting.
        const token = await decryptOAuthToken(stored, context as unknown as AuthContext)
        const revoked = await revokeAppleToken(apple, { token, type: link.refreshToken ? 'refresh_token' : 'access_token' })
        if (revoked === 'unknown-token') context.logger.warn('Apple no longer knows an Apple grant’s token, so it was forgotten unrevoked')
      } catch (error) {
        options?.onError?.(error)
        if (strict) throw new APIError('BAD_GATEWAY', { message: serverMessages().server.auth.appleRevocationFailed })
        continue
      }
      await forgetAppleTokens(link.id)
    }
  }
  const oidcIssuer = options?.auth?.oidc?.issuer
  const { handler } = authInstance
  return Object.assign(authInstance, {
    handler: options?.baseURL ? handler : (request: Request) => handler(atPublicOrigin(request)),
    manageAccount: {
      linkedProviders: async (headers: Headers) =>
        (await authInstance.api.listUserAccounts({ headers }))
          .filter((account) => linkedAccountActive(account, oidcIssuer))
          .map((account) => account.providerId),
      changeEmail: async ({ headers, newEmail, password }: { headers: Headers; newEmail: string; password: string }) => {
        await authInstance.api.verifyPassword({ body: { password }, headers })
        return authInstance.api.changeEmail({ body: { newEmail, callbackURL: appPath('/account') }, headers })
      },
      unlinkAccount: async ({ headers, providerId }: { headers: Headers; providerId: string }) => {
        const session = await authInstance.api.getSession({ headers })
        if (!session) throw new APIError('UNAUTHORIZED')
        return serializeAccountMutation(session.user.id, async () => {
          const candidates = await database
            .select({ id: accountTable.id, providerId: accountTable.providerId, accountId: accountTable.accountId })
            .from(accountTable)
            .where(and(eq(accountTable.userId, session.user.id), eq(accountTable.providerId, providerId)))
            .all()
          const target = candidates.find((account) => linkedAccountActive(account, oidcIssuer)) ?? candidates[0]
          if (!target) throw new APIError('BAD_REQUEST', { message: serverMessages().server.auth.signInMethodNotFound })
          const remaining = await database
            .select({ providerId: accountTable.providerId, accountId: accountTable.accountId })
            .from(accountTable)
            .where(and(eq(accountTable.userId, session.user.id), ne(accountTable.id, target.id)))
            .all()
          const usable = remaining.some(
            (account) =>
              linkedAccountActive(account, oidcIssuer) &&
              (account.providerId === 'credential'
                ? auth.password
                : auth.socialProviders.includes(account.providerId as (typeof auth.socialProviders)[number])),
          )
          if (!usable) throw new APIError('BAD_REQUEST', { message: serverMessages().server.auth.lastSignInMethod })
          if (target.providerId === 'apple') await revokeAppleGrant(session.user.id, { strict: false })
          return authInstance.api.unlinkAccount({ body: { accountId: target.id }, headers })
        })
      },
      /** Ends the account's Apple grant before the account is deleted; throws when Apple does not confirm. */
      revokeAppleGrant: (userId: string) => revokeAppleGrant(userId, { strict: true }),
      /**
       * Acts on Apple's notice about one of its people. Either way Apple has already ended the grant, so the person is
       * signed out and the tokens are forgotten. Ending consent keeps the link, so their next Apple sign-in finds the same
       * account. A deleted Apple account can never sign in again, so its link goes, unless it was the account's only way
       * in: then the link stays until the account is deleted, so Apple's next notice can try again, and this answers the
       * account to delete, with `removeLink` for a deletion that refuses for good.
       */
      appleAccountChanged: async (
        event: AppleAccountEvent,
      ): Promise<{ userId: string; superAdmin: boolean; removeLink: () => Promise<void> } | undefined> => {
        if (event.type !== 'consent-revoked' && event.type !== 'account-deleted') return undefined
        const link = await database
          .select({ id: accountTable.id, userId: accountTable.userId, role: userTable.role })
          .from(accountTable)
          .innerJoin(userTable, eq(userTable.id, accountTable.userId))
          .where(and(eq(accountTable.providerId, 'apple'), eq(accountTable.accountId, event.sub)))
          .get()
        if (!link) return undefined
        await (await authInstance.$context).internalAdapter.deleteUserSessions(link.userId)
        await forgetAppleTokens(link.id)
        if (event.type === 'consent-revoked') return undefined
        const removeLink = async () => {
          await database.delete(accountTable).where(eq(accountTable.id, link.id)).run()
        }
        // Any other sign-in row keeps the account, even one for a method this server has switched off: an admin can switch
        // it back on, and a deletion cannot be undone. Unlinking checks for a working method because a refusal can be retried.
        const otherWayIn = await database
          .select({ id: accountTable.id })
          .from(accountTable)
          .where(and(eq(accountTable.userId, link.userId), ne(accountTable.id, link.id)))
          .get()
        if (!otherWayIn) return { userId: link.userId, superAdmin: link.role === 'super_admin', removeLink }
        await removeLink()
        return undefined
      },
    },
    /** Who Apple's notifications may be addressed to: the Services ID, and on the hosted service the app's bundle. */
    appleNotificationAudiences: apple ? [apple.clientId, ...(hostedDeployment() ? [mobileAppId] : [])] : [],
  })
}

export type Auth = ReturnType<typeof createAuth>

// Every way a user is created or renamed ends here, including sign-in providers and direct API calls the forms never limit.
function withBoundedName<User extends { name?: string | null }>(user: User) {
  return typeof user.name === 'string' ? { ...user, name: boundedUserName(user.name) } : user
}
