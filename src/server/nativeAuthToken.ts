import crypto from 'node:crypto'
import { getAuthStateVerificationIdentifier, type AuthContext, type GenericEndpointContext } from 'better-auth'
import { createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { constantTimeEqual, symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { generateIdTokenNonce, getOAuthCallbackPath, handleOAuthUserInfo, linkOAuthAccount } from 'better-auth/oauth2'
import { z } from 'zod'
import { appPath } from '../basePath'
import { SOCIAL_AUTH_PROVIDERS } from '../core/auth'
import {
  isNativeAuthNext,
  NATIVE_AUTH_ERROR_CODE,
  NATIVE_AUTH_ERROR_QUERY,
  NATIVE_AUTH_SUCCESS_QUERY,
  PKCE_VALUE,
} from '../contracts/nativeAuth'
import { authInviteToken, withAuthInvite } from './authInvite'
import { copyRequest } from './copyRequest'
import { isSameOriginRequest } from './origins'

/** How long the shell has to collect a sign-in the provider's callback left for it. */
const EXCHANGE_MINUTES = 3
/** How long the person has at the provider, consent screens included; longer than the exchange lives. */
const PROVIDER_MINUTES = 10
/** How long a browser that repeats the provider's callback is given the answer again; shorter than the exchange lives. */
const ANSWER_MINUTES = 2
/** How long a repeated callback waits for the first one, still asking the provider, to leave its answer. */
const ANSWER_WAIT_MS = 5000
/** How long an 'answering' marker outlives a callback that died before clearing it. */
const MARKER_SECONDS = 30
const ANSWER_POLL_MS = 250
/**
 * The two endpoints a shell's WebView posts its answer to. Its form navigation may carry a `null` origin, so these alone
 * accept one without a named origin when the browser otherwise vouches for this application; any origin a request does
 * name must still be this application's.
 */
const PROOF_ENDPOINTS = new Set(['/native-auth-token/exchange', '/native-auth-token/consume'])
/** The refusal the shell is given, and the code the page hands back, while the deployment keeps native social sign-in off. */
const NATIVE_SIGN_IN_OFF = 'native_sign_in_off'

/** Read on every step, so turning the setting off also strands each sign-in already under way. */
type NativeSocialSignInAllowed = () => Promise<boolean>

const asked = z.object({
  action: z.enum(['link', 'sign-in']),
  challenge: z.string().regex(PKCE_VALUE),
  provider: z.enum(SOCIAL_AUTH_PROVIDERS),
  next: z.string().refine(isNativeAuthNext),
})
const startBody = asked.extend({ requestSignUp: z.boolean().optional() })
const startedSchema = startBody.extend({ codeVerifier: z.string(), idTokenNonce: z.string().optional() })
type Started = z.infer<typeof startedSchema>

/**
 * What the browser the shell opened leaves for that shell, and never keeps itself: anyone can send an address that opens
 * that browser, so it is never signed in and links nothing. Only the shell that asked holds the verifier that collects it.
 */
const exchangeRecordSchema = z.discriminatedUnion('action', [
  /** A session the provider's sign-in created, for the shell's WebView to take. */
  asked.extend({ action: z.literal('sign-in'), sessionToken: z.string().min(1), userId: z.string().min(1) }),
  /** Proof of who signed in to the provider, for the shell, signed in itself, to link to its own account. */
  asked.extend({ action: z.literal('link'), proof: z.string().min(1) }),
])
type ExchangeRecord = z.infer<typeof exchangeRecordSchema>
const proofSchema = z.object({
  account: z.record(z.string(), z.unknown()),
  userInfo: z.record(z.string(), z.unknown()),
  profile: z.record(z.string(), z.unknown()),
  scopes: z.array(z.string()).optional(),
})
const exchangeBody = z.object({
  id: z.string().min(32).max(128),
  token: z.string().min(32).max(128),
  verifier: z.string().regex(PKCE_VALUE),
  navigation: z.literal('1').optional(),
})

const startedIdentifier = (state: string) => `native-auth-state:${state}`
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('base64url')
/** The exchange is found by its id and the hash of its token, so a leaked row cannot be collected. */
const exchangeIdentifier = (id: string, token: string) => `native-auth:${id}:${sha256(token)}`
const randomToken = (bytes: number) => crypto.randomBytes(bytes).toString('base64url')

/** Where the browser returns to the page that hands the shell its answer; the answer rides in the fragment, which no server logs. */
function pageReturn(baseURL: string, started: Started, answer: { id: string; token: string } | { error: string }) {
  const page = new URL(appPath('/native-auth'), new URL(baseURL).origin)
  page.search = new URLSearchParams({
    action: started.action,
    challenge: started.challenge,
    complete: 'true',
    next: started.next,
    provider: started.provider,
    ...('error' in answer ? { error: answer.error } : {}),
  }).toString()
  if ('id' in answer) page.hash = new URLSearchParams(answer).toString()
  return page.toString()
}

/**
 * Where a callback's answer is kept, under the state and the provider's code together: the state alone shows in the
 * provider's address, but only the browser the provider sent back holds the code. A callback without a code keeps
 * nothing, since its state alone would then fetch the answer and the destination it names.
 */
const answerKey = (state: string, code: unknown) => (typeof code === 'string' && code ? sha256(`${state}\0${code}`) : null)
const answeredIdentifier = (key: string) => `native-auth-answer:${key}`
/** Marks a callback still asking the provider, so only a repeat of one waits for its answer. */
const answeringIdentifier = (key: string) => `native-auth-answering:${key}`
/** The one poll per callback on this server, however many times the browser repeats it, and when it may stop. */
const waits = new Map<string, { answer: Promise<string | null>; deadline: number }>()

async function keptAnswer(context: GenericEndpointContext, key: string) {
  const kept = await context.context.internalAdapter.findVerificationValue(answeredIdentifier(key))
  if (!kept || kept.expiresAt <= new Date()) return null
  return symmetricDecrypt({ key: context.context.secret, data: kept.value })
}

/** Waits while the callback that holds the marker is still asking the provider, and ends once it clears it. */
async function awaitAnswer(context: GenericEndpointContext, key: string, deadline: () => number) {
  for (;;) {
    const answer = await keptAnswer(context, key)
    // The answer may have been kept while that read was on its way back, so the wait ends only on a read that started
    // after the deadline, and a copy that joined meanwhile has moved the deadline on.
    if (answer || Date.now() >= deadline()) {
      const askedAt = Date.now()
      const last = answer ?? (await keptAnswer(context, key))
      if (last || askedAt >= deadline()) return last
      continue
    }
    const marker = await context.context.internalAdapter.findVerificationValue(answeringIdentifier(key))
    // The answer is kept before the marker is cleared, so one more read after the marker is gone cannot miss it.
    if (!marker || marker.expiresAt <= new Date()) return keptAnswer(context, key)
    await new Promise((resolve) => setTimeout(resolve, ANSWER_POLL_MS))
  }
}

/**
 * Polls once per callback on this server and runs until the latest copy's deadline, while each copy stops at its own:
 * at its deadline it takes one fresh read and ends, whatever later copies still wait for.
 */
async function waitForAnswer(context: GenericEndpointContext, key: string) {
  const deadline = Date.now() + ANSWER_WAIT_MS
  let wait = waits.get(key)
  if (wait) wait.deadline = Math.max(wait.deadline, deadline)
  else {
    const started = { deadline, answer: Promise.resolve<string | null>(null) }
    started.answer = awaitAnswer(context, key, () => started.deadline).finally(() => waits.delete(key))
    waits.set(key, started)
    wait = started
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const ownDeadline = new Promise<'deadline'>((resolve) => (timer = setTimeout(() => resolve('deadline'), deadline - Date.now())))
  try {
    const answer = await Promise.race([wait.answer, ownDeadline])
    if (answer !== 'deadline') return answer
    // This copy's own last read races the shared poll: whichever finds the answer first ends it, and a read that fails,
    // stalls or comes back empty never hides an answer the poll already has.
    const own = keptAnswer(context, key).catch(() => null)
    const shared = wait.answer.catch(() => null)
    const first = await Promise.race([own, shared.then((found) => found ?? own)])
    return first ?? (await Promise.race([shared, Promise.resolve(null)]))
  } finally {
    clearTimeout(timer)
  }
}

/** The answer kept for a callback whose state is gone, or null when there is none, after waiting for one in flight. */
async function repeatedAnswer(context: GenericEndpointContext, key: string | null, allowed: NativeSocialSignInAllowed) {
  if (!key) return null
  let answer: string | null
  try {
    answer = await waitForAnswer(context, key)
  } catch (error) {
    // A lookup that fails leaves the callback unanswered like any other, so it goes on to fail Better Auth's state check.
    context.context.logger.error('Native callback answer lookup failed', error)
    return null
  }
  // A repeat after native social sign-in went off gets the refusal, not the exchange token the first was given.
  return answer && !(await allowed()) ? refusedAnswer(answer) : answer
}

/** A kept answer turned into the refusal: the same page with `native_sign_in_off` and no exchange token. */
function refusedAnswer(answer: string) {
  const page = new URL(answer)
  page.hash = ''
  page.searchParams.set('error', NATIVE_SIGN_IN_OFF)
  return page.toString()
}

/**
 * The provider's answer to what the shell started, or the answer it was already given when the browser repeats the
 * callback, or null for a callback the site started or nobody did. A sign-in gets its session stored for the shell to
 * collect; this browser is given none.
 *
 * The answer is kept for a short while, so a browser that sends the same callback again, as an Android system browser
 * can, is sent to the same page instead of failing on the state the first one consumed. It carries the exchange token,
 * so it is stored encrypted; collecting a sign-in from it still needs the verifier only the shell holds.
 */
async function answerShell(context: GenericEndpointContext, state: string, allowed: NativeSocialSignInAllowed) {
  const internal = context.context.internalAdapter
  const key = answerKey(state, context.query?.code)
  // A read first, so only a callback the shell started marks itself, and it does so before the state is gone: a repeat
  // that finds no state then always finds the marker or the answer.
  const pending = await internal.findVerificationValue(startedIdentifier(state))
  if (!pending || pending.expiresAt <= new Date()) {
    // The site's own sign-ins go straight on to Better Auth, which checks their state and cookie itself.
    const site = await internal.findVerificationValue(getAuthStateVerificationIdentifier(state))
    if (site && site.expiresAt > new Date()) return null
    return repeatedAnswer(context, key, allowed)
  }
  // Keeping the answer only serves a repeat, so a failure to keep it never fails this callback.
  const keep = async (work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      context.context.logger.error('Native provider answer could not be kept', error)
    }
  }
  if (key) {
    const expiresAt = new Date(Date.now() + MARKER_SECONDS * 1000)
    await keep(() => internal.createVerificationValue({ identifier: answeringIdentifier(key), value: '{}', expiresAt }))
  }
  // Only the copy that consumed the state clears the marker, or a later one that already read the answer, so no copy
  // ends another's wait while the first is still asking the provider; a marker nobody clears dies within its expiry.
  let clear = false
  try {
    const stored = await internal.consumeVerificationValue(startedIdentifier(state))
    clear = Boolean(stored)
    const started = stored && stored.expiresAt > new Date() ? startedSchema.safeParse(JSON.parse(stored.value)).data : undefined
    if (!started) {
      const answer = await repeatedAnswer(context, key, allowed)
      clear ||= Boolean(answer)
      return answer
    }
    const answer = await answerStarted(context, started, allowed)
    if (key) {
      const expiresAt = new Date(Date.now() + ANSWER_MINUTES * 60 * 1000)
      await keep(async () => {
        const value = await symmetricEncrypt({ key: context.context.secret, data: answer })
        await internal.createVerificationValue({ identifier: answeredIdentifier(key), value, expiresAt })
      })
    }
    return answer
  } finally {
    if (key && clear) await keep(() => internal.deleteVerificationByIdentifier(answeringIdentifier(key)))
  }
}

const callbackQuery = z.object({
  code: z.string().optional(),
  error: z.string().optional(),
  iss: z.string().optional(),
  // Apple sends the person's name beside the code, once, on their first sign-in, and never puts it in the ID token.
  user: z.string().max(4096).optional(),
})

/** Apple's `user` field as Better Auth's own callback reads it: JSON, or nothing when it is not. */
function providerUser(value: string | undefined) {
  if (!value) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Runs the checks Better Auth's own callback runs on the provider's answer, then signs the person in without a cookie. */
async function answerStarted(context: GenericEndpointContext, started: Started, allowed: NativeSocialSignInAllowed) {
  const back = (answer: Parameters<typeof pageReturn>[2]) => pageReturn(context.context.baseURL, started, answer)
  // A sign-in started before native social sign-in went off gets no session.
  if (!(await allowed())) return back({ error: NATIVE_SIGN_IN_OFF })
  const query = callbackQuery.parse(context.query)
  const provider = context.context.socialProviders.find((candidate) => candidate.id === started.provider)
  // The path names the provider the site's own rules read, such as whether OpenID Connect may sign people up, so it must
  // be the one this sign-in started with.
  if (context.params?.id !== started.provider) return back({ error: 'provider_refused' })
  // A provider that sends back no code says why, such as `access_denied` when the person cancelled.
  if (!query.code) return back({ error: query.error && NATIVE_AUTH_ERROR_CODE.test(query.error) ? query.error : 'provider_refused' })
  if (!provider) return back({ error: 'provider_refused' })
  if (query.iss && provider.issuer && query.iss !== provider.issuer) return back({ error: 'issuer_mismatch' })
  if (provider.requiresIdTokenNonce && !started.idTokenNonce) return back({ error: 'provider_refused' })
  try {
    const tokens = await provider.validateAuthorizationCode({
      code: query.code,
      codeVerifier: started.codeVerifier,
      redirectURI: `${context.context.baseURL}${getOAuthCallbackPath(provider)}`,
    })
    const result =
      tokens && (await provider.getUserInfo({ ...tokens, user: providerUser(query.user), expectedIdTokenNonce: started.idTokenNonce }))
    if (!tokens || !result?.user) return back({ error: 'provider_refused' })
    // Kept exactly as the provider names it, as Better Auth's own callback does, so it matches the account a web sign-in linked.
    const accountId = String(await provider.accountSubject({ tokens, profile: result.data }))
    if (!accountId.trim() || accountId === 'undefined' || accountId === 'null') return back({ error: 'provider_refused' })
    const account = { providerId: provider.id, accountId, ...tokens, scope: tokens.scopes?.join(',') }
    const expiresAt = new Date(Date.now() + EXCHANGE_MINUTES * 60 * 1000)
    const shell = { challenge: started.challenge, provider: started.provider, next: started.next }
    let record: ExchangeRecord
    if (started.action === 'link') {
      const proof: z.input<typeof proofSchema> = { account, userInfo: result.user, profile: { ...result.data }, scopes: tokens.scopes }
      // The provider's tokens rest here until the shell collects them.
      record = { ...shell, action: 'link', proof: await symmetricEncrypt({ key: context.context.secret, data: JSON.stringify(proof) }) }
    } else {
      if (!result.user.email) return back({ error: 'email_not_found' })
      const email = result.user.email
      // This browser holds no invite cookie of the shell's, so an invite the sign-up continues to is named by where it goes.
      const signedIn = await withAuthInvite(nextInvite(started.next) ?? authInviteToken(), () =>
        handleOAuthUserInfo(context, {
          userInfo: { ...result.user, id: accountId, email, name: result.user.name || '' },
          account,
          callbackURL: started.next,
          disableSignUp: (provider.disableImplicitSignUp && !started.requestSignUp) || provider.options?.disableSignUp,
          overrideUserInfo: provider.options?.overrideUserInfoOnSignIn,
          source: { method: 'oauth', oauth: { providerId: provider.id, profile: { ...result.data } } },
        }),
      )
      if (signedIn.error || !signedIn.data) return back({ error: (signedIn.error ?? 'provider_refused').split(' ').join('_') })
      // A session nobody collects lapses with its answer; collecting it gives it the deployment's usual lifetime.
      await context.context.internalAdapter.updateSession(signedIn.data.session.token, { expiresAt })
      record = { ...shell, action: 'sign-in', sessionToken: signedIn.data.session.token, userId: signedIn.data.user.id }
    }
    const id = randomToken(24)
    const token = randomToken(32)
    await context.context.internalAdapter.createVerificationValue({
      identifier: exchangeIdentifier(id, token),
      value: JSON.stringify(record),
      expiresAt,
    })
    return back({ id, token })
  } catch (error) {
    if (isAPIError(error) && typeof error.body?.code === 'string') return back({ error: error.body.code.toLowerCase() })
    context.context.logger.error('Native provider answer failed', error)
    return back({ error: 'provider_refused' })
  }
}

/** The invite token a destination such as `/invite/<token>` names, or undefined for any other destination. */
function nextInvite(next: string) {
  const invite = /^\/invite\/([^/]+)$/.exec(new URL(next, 'https://native-auth.invalid').pathname)?.[1]
  try {
    return invite ? decodeURIComponent(invite) : undefined
  } catch {
    return undefined
  }
}

/** Links the proven identity to whoever the shell is signed in as, by the rules a link started on the site follows. */
async function linkProof(context: GenericEndpointContext, record: Extract<ExchangeRecord, { action: 'link' }>) {
  const session = await getSessionFromCtx(context)
  if (!session) return 'Sign in before linking a provider'
  const proof = proofSchema.parse(JSON.parse(await symmetricDecrypt({ key: context.context.secret, data: record.proof })))
  // JSON kept the token expiry dates as strings.
  const account = Object.fromEntries(
    Object.entries(proof.account).map(([key, value]) => [
      key,
      key.endsWith('ExpiresAt') && typeof value === 'string' ? new Date(value) : value,
    ]),
  )
  const linked = await linkOAuthAccount(context, {
    link: { userId: session.user.id, email: session.user.email },
    userInfo: proof.userInfo,
    account: account as Parameters<typeof linkOAuthAccount>[1]['account'],
    profile: proof.profile,
    scopes: proof.scopes,
  })
  return linked.linked ? null : linked.error.message || linked.error.code
}

const hasChallenge = (record: ExchangeRecord, verifier: string) => constantTimeEqual(sha256(verifier), record.challenge)

async function exchangeRecord(context: GenericEndpointContext, identifier: string) {
  const exchange = await context.context.internalAdapter.findVerificationValue(identifier)
  if (!exchange || exchange.expiresAt <= new Date()) return null
  try {
    return exchangeRecordSchema.safeParse(JSON.parse(exchange.value)).data ?? null
  } catch {
    return null
  }
}

/**
 * The request a proof endpoint answers, or the refusal of one another site sent. A WebView may post its form with a
 * `null` origin, which is filled in here so Better Auth's own check passes; the request must still show it came from this
 * application, since a form from anywhere else would sign its visitor in to whichever account the sender holds an answer for.
 */
function nativeAuthProofRequest(request: Request, baseURL: string) {
  if (request.method !== 'POST') return request
  const pathname = new URL(request.url).pathname.replace(/\/+$/, '')
  const authPath = appPath('/api/auth')
  if (!pathname.startsWith(`${authPath}/`) || !PROOF_ENDPOINTS.has(pathname.slice(authPath.length))) return request
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  const named = Boolean(origin && origin !== 'null')
  // A page the WebView loads itself may say `null`, but a sandboxed frame on another site says the same, so `null` passes
  // only with the browser's word that no other site started it. A browser that sends neither, such as Firefox before 70,
  // must name this application as the page that posted the form: one that names nothing may come from a page that asked
  // for no referrer, so it is refused.
  const foreign = named
    ? !isSameOriginRequest(request)
    : site
      ? site !== 'same-origin' && site !== 'none'
      : origin === 'null' || !isSameOriginRequest(request, { allowReferer: true })
  if (foreign) return new Response('cross-site request rejected', { status: 403 })
  if (named) return request
  const headers = new Headers(request.headers)
  headers.set('origin', new URL(baseURL).origin)
  return copyRequest(request, request.url, headers)
}

/**
 * Signs a person in through their provider in the system browser the native app opens, since providers refuse an
 * embedded WebView. The browser never receives the session: the callback stores it for the app to collect with the
 * PKCE verifier only the app holds.
 *
 * Any installed app can claim the scheme the answer comes back on and start a sign-in with a verifier of its own, so every
 * step refuses while `allowed` says the deployment keeps native social sign-in off. Password sign-in is untouched.
 */
export function nativeAuthToken({ allowed }: { allowed: NativeSocialSignInAllowed }) {
  return {
    id: 'stlquest-native-auth-token',
    onRequest: async (request: Request, context: AuthContext) => {
      const normalized = nativeAuthProofRequest(request, context.baseURL)
      if (normalized instanceof Response) return { response: normalized }
      if (normalized !== request) return { request: normalized }
    },
    hooks: {
      before: [
        {
          matcher: (context: { path?: string; method?: string }) =>
            Boolean(context.path?.startsWith('/callback/')) && context.method === 'GET',
          handler: createAuthMiddleware(async (context) => {
            const state: unknown = context.query?.state
            const answer = typeof state === 'string' ? await answerShell(context, state, allowed) : null
            if (answer) throw context.redirect(answer)
          }),
        },
      ],
    },
    endpoints: {
      startNativeAuth: createAuthEndpoint('/native-auth-token/start', { method: 'POST', body: startBody }, async (context) => {
        if (!(await allowed())) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        const provider = context.context.socialProviders.find((candidate) => candidate.id === context.body.provider)
        if (!provider) throw context.error('BAD_REQUEST', { message: 'Provider is not available' })
        const state = randomToken(32)
        const codeVerifier = randomToken(64)
        const idTokenNonce = generateIdTokenNonce(provider)
        await context.context.internalAdapter.createVerificationValue({
          identifier: startedIdentifier(state),
          value: JSON.stringify({ ...context.body, codeVerifier, idTokenNonce } satisfies Started),
          expiresAt: new Date(Date.now() + PROVIDER_MINUTES * 60 * 1000),
        })
        const url = await provider.createAuthorizationURL({
          state,
          codeVerifier,
          idTokenNonce,
          redirectURI: `${context.context.baseURL}${getOAuthCallbackPath(provider)}`,
        })
        return context.json({ url: url.toString() })
      }),
      exchangeNativeAuthToken: createAuthEndpoint(
        '/native-auth-token/exchange',
        { method: 'POST', body: exchangeBody, metadata: { allowedMediaTypes: ['application/json', 'application/x-www-form-urlencoded'] } },
        async (context) => {
          const origin = new URL(context.context.baseURL).origin
          // A form navigation lands somewhere either way: on sign-in with the refusal, or on the destination signed in.
          const land = (path: string, query: string) => {
            const destination = new URL(appPath(path), origin)
            destination.searchParams.set(query, context.body.id)
            context.setHeader('cache-control', 'no-store')
            return context.redirect(destination.toString())
          }
          const refuse = (message: string, status: 'BAD_REQUEST' | 'FORBIDDEN' = 'BAD_REQUEST') =>
            context.body.navigation === '1' ? land('/sign-in', NATIVE_AUTH_ERROR_QUERY) : context.error(status, { message })
          if (!(await allowed())) throw refuse(NATIVE_SIGN_IN_OFF, 'FORBIDDEN')
          const record = await exchangeRecord(context, exchangeIdentifier(context.body.id, context.body.token))
          if (!record || !hasChallenge(record, context.body.verifier)) throw refuse('Invalid token')
          if (record.action === 'link') {
            const refusal = await linkProof(context, record)
            if (refusal) throw refuse(refusal)
          } else {
            const session = await context.context.internalAdapter.findSession(record.sessionToken)
            if (!session || session.session.userId !== record.userId || session.session.expiresAt <= new Date())
              throw refuse('Session not found')
            const accounts = await context.context.internalAdapter.findAccounts(record.userId)
            if (!accounts.some((account) => account.providerId === record.provider)) throw refuse('Provider is not linked')
            // The callback left the session to lapse with its answer; the shell collected it, so it lives as long as any other.
            const expiresAt = new Date(Date.now() + context.context.sessionConfig.expiresIn * 1000)
            await context.context.internalAdapter.updateSession(record.sessionToken, { expiresAt })
            await setSessionCookie(context, { ...session, session: { ...session.session, expiresAt } })
          }
          if (context.body.navigation === '1') throw land(record.next, NATIVE_AUTH_SUCCESS_QUERY)
          return context.json({ id: context.body.id, action: record.action, provider: record.provider, next: record.next })
        },
      ),
      /** Spends the answer once the shell has taken it, so nobody, the shell included, collects it again. */
      consumeNativeAuthToken: createAuthEndpoint('/native-auth-token/consume', { method: 'POST', body: exchangeBody }, async (context) => {
        if (!(await allowed())) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        const identifier = exchangeIdentifier(context.body.id, context.body.token)
        const record = await exchangeRecord(context, identifier)
        if (!record || !hasChallenge(record, context.body.verifier)) throw context.error('BAD_REQUEST', { message: 'Invalid token' })
        await context.context.internalAdapter.consumeVerificationValue(identifier)
        return context.json({ ok: true })
      }),
    },
  }
}
