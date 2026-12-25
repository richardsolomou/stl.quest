import crypto from 'node:crypto'
import { getAuthStateVerificationIdentifier, type AuthContext, type GenericEndpointContext } from 'better-auth'
import { createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError, sessionMiddleware } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { constantTimeEqual, symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { generateIdTokenNonce, getOAuthCallbackPath, handleOAuthUserInfo, linkOAuthAccount } from 'better-auth/oauth2'
import { z } from 'zod'
import { appPath } from '../basePath'
import { SOCIAL_AUTH_PROVIDERS } from '../core/auth'
import {
  isNativeAuthNext,
  NATIVE_AUTH_ACTIONS,
  NATIVE_AUTH_ERROR_CODE,
  NATIVE_AUTH_ERROR_QUERY,
  NATIVE_AUTH_RETURN_ATTEMPT,
  NATIVE_AUTH_RETURN_CODE,
  NATIVE_AUTH_RETURN_ERROR,
  NATIVE_AUTH_RETURN_PATH,
  NATIVE_AUTH_SUCCESS_QUERY,
  nativeAuthErrorCode,
  nativeAuthKeyClientData,
  nativeAuthStartClientData,
  PKCE_VALUE,
  readNativeLinkNext,
} from '../contracts/nativeAuth'
import { NATIVE_PLATFORMS, type NativePlatform } from '../contracts/nativeBridge'
import type { AppAttestEnvironment, AttestedKey } from './appAttest'
import { authInviteToken, withAuthInvite } from './authInvite'
import { copyRequest } from './copyRequest'
import type { AppAttestKeys, NativeAppBinding } from './nativeAttestation'
import { isSameOriginRequest } from './origins'

/** How long a shell has to spend the nonce it asked for on a key or a start. */
const NONCE_MINUTES = 5
/** How long the shell has to start a link once the page asked for its intent. */
const LINK_INTENT_MINUTES = 5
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
 * Marks every start, answer and exchange this protocol stores, so one a server before the app binding stored, whose
 * answer went to whichever app claimed the old custom scheme, is never honoured.
 */
const PROTOCOL = 2
/**
 * The two endpoints a shell's WebView posts its answer to. Its form navigation may carry a `null` origin, so these alone
 * accept one without a named origin when the browser otherwise vouches for this application; any origin a request does
 * name must still be this application's.
 */
const PROOF_ENDPOINTS = new Set(['/native-auth-token/exchange', '/native-auth-token/consume'])
/** The refusal the shell is given, and the code the return carries, while the deployment keeps native social sign-in off. */
const NATIVE_SIGN_IN_OFF = 'native_sign_in_off'
/** The refusal of a start or key whose proof does not show it came from the STL Quest app. */
const APP_NOT_PROVEN = 'app_not_proven'
/** The refusal of a link whose intent is spent, expired, unknown, or was made for another provider. */
const LINK_INTENT_INVALID = 'link_intent_invalid'

/** Read on every step, so turning the setting off also strands each sign-in already under way. */
type NativeSocialSignInAllowed = () => Promise<boolean>
/** Whether the deployment still allows a sign-in the app proved on this platform: the setting and that platform's binding. */
type PlatformAllowed = (platform: NativePlatform) => Promise<boolean>

const ATTEMPT = z.string().min(32).max(128)
const NONCE = z.string().regex(/^[\w-]{43}$/)
const asked = z.object({
  action: z.enum(NATIVE_AUTH_ACTIONS),
  challenge: z.string().regex(PKCE_VALUE),
  provider: z.enum(SOCIAL_AUTH_PROVIDERS),
  next: z.string().refine(isNativeAuthNext),
})
const nonceBody = z.object({ platform: z.enum(NATIVE_PLATFORMS) })
const keyBody = z.object({
  nonce: NONCE,
  // Apple's key identifier: the SHA-256 of the key, in base64.
  keyId: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  attestation: z.string().min(1).max(16_384),
})
const linkIntentSchema = z.object({ userId: z.string().min(1), provider: asked.shape.provider })
const startBody = asked.extend({
  platform: z.enum(NATIVE_PLATFORMS),
  nonce: NONCE,
  requestSignUp: z.boolean(),
  keyId: keyBody.shape.keyId.optional(),
  assertion: z.string().min(1).max(4096).optional(),
  integrityToken: z.string().min(1).max(16_384).optional(),
})
const startedSchema = asked.extend({
  protocol: z.literal(PROTOCOL),
  /** The platform the app proved this start on, whose binding every later step checks again. */
  platform: z.enum(NATIVE_PLATFORMS),
  requestSignUp: z.boolean(),
  codeVerifier: z.string(),
  idTokenNonce: z.string().optional(),
  /** The account a link was asked for from; absent from a link whose page named no intent, which is never attached. */
  linkUserId: linkIntentSchema.shape.userId.optional(),
  /** The attempt's id, which the return names, and where its answer is stored, fixed when the shell was given its token. */
  attempt: ATTEMPT,
  exchange: z.string(),
})
type Started = z.infer<typeof startedSchema>

/**
 * What the browser the shell opened leaves for that shell, and never keeps itself: the browser is never signed in and links
 * nothing. Only the shell that proved its start holds the attempt's token and the verifier that collect it.
 */
const answeredSchema = asked.extend({
  protocol: z.literal(PROTOCOL),
  platform: startedSchema.shape.platform,
  /** The hash of the completion code only the return carried, which the shell must show beside its token and verifier. */
  completion: z.string().min(1),
})
const exchangeRecordSchema = z.discriminatedUnion('action', [
  /** A session the provider's sign-in created, for the shell's WebView to take. */
  answeredSchema.extend({ action: z.literal('sign-in'), sessionToken: z.string().min(1), userId: z.string().min(1) }),
  /** Proof of who signed in to the provider, for the shell to link to the account that asked, while still signed in as it. */
  answeredSchema.extend({ action: z.literal('link'), proof: z.string().min(1), linkUserId: startedSchema.shape.linkUserId }),
])
type ExchangeRecord = z.infer<typeof exchangeRecordSchema>
const proofSchema = z.object({
  account: z.record(z.string(), z.unknown()),
  userInfo: z.record(z.string(), z.unknown()),
  profile: z.record(z.string(), z.unknown()),
  scopes: z.array(z.string()).optional(),
})
const exchangeBody = z.object({
  id: ATTEMPT,
  token: ATTEMPT,
  code: ATTEMPT,
  verifier: z.string().regex(PKCE_VALUE),
  navigation: z.literal('1').optional(),
})

const nonceIdentifier = (nonce: string) => `native-auth-nonce:${nonce}`
/** Kept under the intent's hash, so a leaked row names no link. */
const linkIntentIdentifier = (intent: string) => `native-auth-link:${sha256(intent)}`
const startedIdentifier = (state: string) => `native-auth-state:${state}`
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('base64url')
/** The exchange is found by its id and the hash of its token, so a leaked row cannot be collected. */
const exchangeIdentifier = (id: string, token: string) => `native-auth:${id}:${sha256(token)}`
const randomToken = (bytes: number) => crypto.randomBytes(bytes).toString('base64url')

/**
 * Where the browser hands control back to the app: the attempt the provider answered, and either why it was refused or
 * the code that completes it.
 */
function shellReturn(baseURL: string, started: Started, outcome: { error: string } | { code: string }) {
  const page = new URL(appPath(NATIVE_AUTH_RETURN_PATH), new URL(baseURL).origin)
  page.searchParams.set(NATIVE_AUTH_RETURN_ATTEMPT, started.attempt)
  if ('error' in outcome) page.searchParams.set(NATIVE_AUTH_RETURN_ERROR, nativeAuthErrorCode(outcome.error))
  else page.searchParams.set(NATIVE_AUTH_RETURN_CODE, outcome.code)
  return page.toString()
}

/**
 * Where a callback's answer is kept, under the state and the provider's code together: the state alone shows in the
 * provider's address, but only the browser the provider sent back holds the code. A callback without a code keeps
 * nothing, since its state alone would then fetch the answer.
 */
const answerKey = (state: string, code: unknown) => (typeof code === 'string' && code ? sha256(`${state}\0${code}`) : null)
const answeredIdentifier = (key: string) => `native-auth-answer:${PROTOCOL}:${key}`
/** Marks a callback still asking the provider, so only a repeat of one waits for its answer. */
const answeringIdentifier = (key: string) => `native-auth-answering:${PROTOCOL}:${key}`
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
async function repeatedAnswer(context: GenericEndpointContext, key: string | null) {
  if (!key) return null
  try {
    return await waitForAnswer(context, key)
  } catch (error) {
    // A lookup that fails leaves the callback unanswered like any other, so it goes on to fail Better Auth's state check.
    context.context.logger.error('Native callback answer lookup failed', error)
    return null
  }
}

/** An answer turned into the refusal: the same return, refused with `native_sign_in_off` and without its code. */
function refusedAnswer(answer: string) {
  const page = new URL(answer)
  page.searchParams.delete(NATIVE_AUTH_RETURN_CODE)
  page.searchParams.set(NATIVE_AUTH_RETURN_ERROR, NATIVE_SIGN_IN_OFF)
  return page.toString()
}

/**
 * The return for what the shell started, or the return it was already given when the browser repeats the callback, or
 * null for a callback the site started or nobody did. A sign-in gets its session stored for the shell to collect; this
 * browser is given none.
 *
 * The return is kept for a short while, so a browser that sends the same callback again, as an Android system browser
 * can, is sent to the same return instead of failing on the state the first one consumed. It names the attempt, so it is
 * stored encrypted; collecting the attempt still needs its token and the verifier only the shell holds.
 */
async function answerShell(context: GenericEndpointContext, state: string, allowed: PlatformAllowed) {
  const internal = context.context.internalAdapter
  const key = answerKey(state, context.query?.code)
  // A read first, so only a callback the shell started marks itself, and it does so before the state is gone: a repeat
  // that finds no state then always finds the marker or the answer.
  const pending = await internal.findVerificationValue(startedIdentifier(state))
  if (!pending || pending.expiresAt <= new Date()) {
    // The site's own sign-ins go straight on to Better Auth, which checks their state and cookie itself.
    const site = await internal.findVerificationValue(getAuthStateVerificationIdentifier(state))
    if (site && site.expiresAt > new Date()) return null
    return repeatedAnswer(context, key)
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
      const answer = await repeatedAnswer(context, key)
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
async function answerStarted(context: GenericEndpointContext, started: Started, allowed: PlatformAllowed) {
  const back = (error: string) => shellReturn(context.context.baseURL, started, { error })
  // A sign-in started before native social sign-in went off, or before its platform lost its binding, gets no session.
  if (!(await allowed(started.platform))) return back(NATIVE_SIGN_IN_OFF)
  const query = callbackQuery.parse(context.query)
  const provider = context.context.socialProviders.find((candidate) => candidate.id === started.provider)
  // The path names the provider the site's own rules read, such as whether OpenID Connect may sign people up, so it must
  // be the one this sign-in started with.
  if (context.params?.id !== started.provider) return back('provider_refused')
  // A provider that sends back no code says why, such as `access_denied` when the person cancelled.
  if (!query.code) return back(query.error && NATIVE_AUTH_ERROR_CODE.test(query.error) ? query.error : 'provider_refused')
  if (!provider) return back('provider_refused')
  if (query.iss && provider.issuer && query.iss !== provider.issuer) return back('issuer_mismatch')
  if (provider.requiresIdTokenNonce && !started.idTokenNonce) return back('provider_refused')
  try {
    const tokens = await provider.validateAuthorizationCode({
      code: query.code,
      codeVerifier: started.codeVerifier,
      redirectURI: `${context.context.baseURL}${getOAuthCallbackPath(provider)}`,
    })
    const result =
      tokens && (await provider.getUserInfo({ ...tokens, user: providerUser(query.user), expectedIdTokenNonce: started.idTokenNonce }))
    if (!tokens || !result?.user) return back('provider_refused')
    // Kept exactly as the provider names it, as Better Auth's own callback does, so it matches the account a web sign-in linked.
    const accountId = String(await provider.accountSubject({ tokens, profile: result.data }))
    if (!accountId.trim() || accountId === 'undefined' || accountId === 'null') return back('provider_refused')
    const account = { providerId: provider.id, accountId, ...tokens, scope: tokens.scopes?.join(',') }
    const expiresAt = new Date(Date.now() + EXCHANGE_MINUTES * 60 * 1000)
    // Only the browser the provider sent back receives this code. When that is the real app's authentication session, the
    // app holds it; when the provider address was sent to someone else, their browser does, and the starter never sees it.
    const code = randomToken(32)
    const shell: Pick<ExchangeRecord, 'protocol' | 'platform' | 'challenge' | 'provider' | 'next' | 'completion'> = {
      protocol: PROTOCOL,
      platform: started.platform,
      challenge: started.challenge,
      provider: started.provider,
      next: started.next,
      completion: sha256(code),
    }
    let record: ExchangeRecord
    if (started.action === 'link') {
      const proof: z.input<typeof proofSchema> = { account, userInfo: result.user, profile: { ...result.data }, scopes: tokens.scopes }
      // The provider's tokens rest here until the shell collects them.
      record = {
        ...shell,
        action: 'link',
        proof: await symmetricEncrypt({ key: context.context.secret, data: JSON.stringify(proof) }),
        linkUserId: started.linkUserId,
      }
    } else {
      if (!result.user.email) return back('email_not_found')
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
      if (signedIn.error || !signedIn.data) return back((signedIn.error ?? 'provider_refused').split(' ').join('_'))
      // A session nobody collects lapses with its answer; collecting it gives it the deployment's usual lifetime.
      await context.context.internalAdapter.updateSession(signedIn.data.session.token, { expiresAt })
      record = { ...shell, action: 'sign-in', sessionToken: signedIn.data.session.token, userId: signedIn.data.user.id }
    }
    await context.context.internalAdapter.createVerificationValue({
      identifier: started.exchange,
      value: JSON.stringify(record),
      expiresAt,
    })
    return shellReturn(context.context.baseURL, started, { code })
  } catch (error) {
    if (isAPIError(error) && typeof error.body?.code === 'string') return back(error.body.code.toLowerCase())
    context.context.logger.error('Native provider answer failed', error)
    return back('provider_refused')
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

/**
 * Spends the intent a link names and says which account asked for it, or null when the intent holds for no such link. It is
 * spent whatever it says, so it never counts twice.
 */
async function spendLinkIntent(context: GenericEndpointContext, intent: string, provider: string) {
  const stored = await context.context.internalAdapter.consumeVerificationValue(linkIntentIdentifier(intent))
  if (!stored || stored.expiresAt <= new Date()) return null
  const link = linkIntentSchema.safeParse(JSON.parse(stored.value)).data
  return link?.provider === provider ? link.userId : null
}

/**
 * Links the proven identity to the account that asked for the link, by the rules a link started on the site follows. The web
 * view must still be signed in as that account: the page stays usable until the system browser opens, so the person may have
 * switched accounts since.
 */
async function linkProof(context: GenericEndpointContext, record: Extract<ExchangeRecord, { action: 'link' }>) {
  const session = await getSessionFromCtx(context)
  if (!session) return 'Sign in before linking a provider'
  // A page loaded before intents existed names none. Refusing here, not at the start, lands its web view on a fresh page,
  // so linking again works.
  if (!record.linkUserId) return 'Start linking again from the account page'
  if (record.linkUserId !== session.user.id) return 'This link was started from another account'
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

/** Whether the shell shows both what it kept, the verifier, and what only its return carried, the completion code. */
const collects = (record: ExchangeRecord, { verifier, code }: { verifier: string; code: string }) =>
  constantTimeEqual(sha256(verifier), record.challenge) && constantTimeEqual(sha256(code), record.completion)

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

/** The App Attest keys, in the table this plugin declares, read and written through Better Auth's own adapter. */
export function appAttestKeys(adapter: Pick<AuthContext['adapter'], 'findOne' | 'create' | 'delete' | 'updateMany'>): AppAttestKeys {
  const model = 'nativeAppKey'
  return {
    find: async (keyId, environment) => {
      const where = [
        { field: 'keyId', value: keyId },
        { field: 'environment', value: environment },
      ]
      const row = await adapter.findOne<AttestedKey>({ model, where })
      return row ? { keyId: row.keyId, publicKey: row.publicKey, counter: row.counter } : null
    },
    save: async (key, environment: AppAttestEnvironment) => {
      // An install that attests the same key again starts its counter over, as Apple does.
      await adapter.delete({ model, where: [{ field: 'keyId', value: key.keyId }] })
      await adapter.create({ model, data: { ...key, environment, createdAt: new Date() } })
    },
    advance: async (keyId, from, to) => {
      const where = [
        { field: 'keyId', value: keyId },
        { field: 'counter', value: from },
      ]
      return (await adapter.updateMany({ model, where, update: { counter: to } })) === 1
    },
  }
}

/**
 * Signs a person in through their provider in the system browser the native app opens, since providers refuse an
 * embedded WebView. The browser never receives the session: the callback stores it for the app to collect with the
 * attempt's token and the PKCE verifier only the app holds.
 *
 * Only the real STL Quest app may start one. It asks for a nonce, then proves the start, nonce and PKCE challenge
 * included, with App Attest on iOS or Play Integrity on Android, as `binding` checks. The provider's callback hands
 * control back through an https return only the real app receives, which carries nothing worth collecting. Every step
 * refuses while `allowed` says the deployment keeps native social sign-in off, or while `binding` binds no platform.
 * Password sign-in is untouched.
 */
export function nativeAuthToken({ allowed, binding }: { allowed: NativeSocialSignInAllowed; binding: NativeAppBinding }) {
  const on = async () => binding.platforms.size > 0 && (await allowed())
  const bound = async (platform: NativePlatform) => binding.platforms.has(platform) && (await allowed())
  /** Spends a nonce whatever the proof that comes with it, so a failed proof still burns it. */
  const spendNonce = async (context: GenericEndpointContext, nonce: string, platform: NativePlatform) => {
    const stored = await context.context.internalAdapter.consumeVerificationValue(nonceIdentifier(nonce))
    return Boolean(stored && stored.expiresAt > new Date() && stored.value === platform)
  }
  return {
    id: 'stlquest-native-auth-token',
    schema: {
      nativeAppKey: {
        fields: {
          keyId: { type: 'string', required: true, unique: true },
          publicKey: { type: 'string', required: true },
          counter: { type: 'number', required: true },
          environment: { type: 'string', required: true },
          createdAt: { type: 'date', required: true },
        },
      },
    } as const,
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
            const answer = typeof state === 'string' ? await answerShell(context, state, bound) : null
            // A repeat after native social sign-in went off gets the refusal, not the return the first was given.
            if (answer) throw context.redirect((await on()) ? answer : refusedAnswer(answer))
          }),
        },
      ],
    },
    endpoints: {
      /** A single-use nonce for the shell's next key or start, with what the shell needs to prove it. */
      nativeAuthNonce: createAuthEndpoint('/native-auth-token/nonce', { method: 'POST', body: nonceBody }, async (context) => {
        if (!(await bound(context.body.platform))) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        const nonce = randomToken(32)
        await context.context.internalAdapter.createVerificationValue({
          identifier: nonceIdentifier(nonce),
          value: context.body.platform,
          expiresAt: new Date(Date.now() + NONCE_MINUTES * 60 * 1000),
        })
        context.setHeader('cache-control', 'no-store')
        return context.json({ nonce, ...binding.shellSettings(context.body.platform) })
      }),
      /** Keeps an iOS install's App Attest key once Apple's attestation of it holds. */
      registerNativeAppKey: createAuthEndpoint('/native-auth-token/key', { method: 'POST', body: keyBody }, async (context) => {
        if (!(await bound('ios'))) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        const { nonce, keyId, attestation } = context.body
        if (!(await spendNonce(context, nonce, 'ios'))) throw context.error('FORBIDDEN', { message: APP_NOT_PROVEN })
        const challenge = nativeAuthKeyClientData({ origin: new URL(context.context.baseURL).origin, nonce, keyId })
        if (!(await binding.registerKey(appAttestKeys(context.context.adapter), { keyId, attestation, challenge })))
          throw context.error('FORBIDDEN', { message: APP_NOT_PROVEN })
        return context.json({ ok: true })
      }),
      /** Records that the signed-in account asks to link a provider, as a single-use intent the page puts in its `next`. */
      nativeLinkIntent: createAuthEndpoint(
        '/native-auth-token/link',
        { method: 'POST', body: linkIntentSchema.pick({ provider: true }), use: [sessionMiddleware] },
        async (context) => {
          if (!(await on())) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
          const intent = randomToken(32)
          const link: z.infer<typeof linkIntentSchema> = { userId: context.context.session.user.id, provider: context.body.provider }
          await context.context.internalAdapter.createVerificationValue({
            identifier: linkIntentIdentifier(intent),
            value: JSON.stringify(link),
            expiresAt: new Date(Date.now() + LINK_INTENT_MINUTES * 60 * 1000),
          })
          context.setHeader('cache-control', 'no-store')
          return context.json({ intent })
        },
      ),
      startNativeAuth: createAuthEndpoint('/native-auth-token/start', { method: 'POST', body: startBody }, async (context) => {
        const { platform, nonce, keyId, assertion, integrityToken, ...request } = context.body
        if (!(await bound(platform))) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        if (!(await spendNonce(context, nonce, platform))) throw context.error('FORBIDDEN', { message: APP_NOT_PROVEN })
        const clientData = nativeAuthStartClientData({ platform, origin: new URL(context.context.baseURL).origin, nonce, ...request })
        if (
          !(await binding.verifyStart(appAttestKeys(context.context.adapter), platform, { keyId, assertion, integrityToken }, clientData))
        )
          throw context.error('FORBIDDEN', { message: APP_NOT_PROVEN })
        const provider = context.context.socialProviders.find((candidate) => candidate.id === request.provider)
        if (!provider) throw context.error('BAD_REQUEST', { message: 'Provider is not available' })
        const link = request.action === 'link' ? readNativeLinkNext(request.next) : null
        const linkUserId = link?.intent ? await spendLinkIntent(context, link.intent, request.provider) : undefined
        if (linkUserId === null) throw context.error('FORBIDDEN', { message: LINK_INTENT_INVALID })
        const state = randomToken(32)
        const codeVerifier = randomToken(64)
        const idTokenNonce = generateIdTokenNonce(provider)
        const attempt = randomToken(24)
        const token = randomToken(32)
        const started: Started = {
          ...request,
          next: link?.next ?? request.next,
          linkUserId,
          protocol: PROTOCOL,
          platform,
          codeVerifier,
          idTokenNonce,
          attempt,
          exchange: exchangeIdentifier(attempt, token),
        }
        await context.context.internalAdapter.createVerificationValue({
          identifier: startedIdentifier(state),
          value: JSON.stringify(started),
          expiresAt: new Date(Date.now() + PROVIDER_MINUTES * 60 * 1000),
        })
        const url = await provider.createAuthorizationURL({
          state,
          codeVerifier,
          idTokenNonce,
          redirectURI: `${context.context.baseURL}${getOAuthCallbackPath(provider)}`,
        })
        context.setHeader('cache-control', 'no-store')
        return context.json({ url: url.toString(), id: attempt, token })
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
          if (!(await on())) throw refuse(NATIVE_SIGN_IN_OFF, 'FORBIDDEN')
          const record = await exchangeRecord(context, exchangeIdentifier(context.body.id, context.body.token))
          if (!record || !collects(record, context.body)) throw refuse('Invalid token')
          // A platform whose binding was withdrawn since the app proved this start strands it, whatever else stays bound.
          if (!(await bound(record.platform))) throw refuse(NATIVE_SIGN_IN_OFF, 'FORBIDDEN')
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
        if (!(await on())) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        const identifier = exchangeIdentifier(context.body.id, context.body.token)
        const record = await exchangeRecord(context, identifier)
        if (!record || !collects(record, context.body)) throw context.error('BAD_REQUEST', { message: 'Invalid token' })
        if (!(await bound(record.platform))) throw context.error('FORBIDDEN', { message: NATIVE_SIGN_IN_OFF })
        await context.context.internalAdapter.consumeVerificationValue(identifier)
        return context.json({ ok: true })
      }),
    },
  }
}
