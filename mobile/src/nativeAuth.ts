import { SOCIAL_AUTH_PROVIDERS, type SocialAuthProvider } from '../../src/core/socialAuthProviders.ts'
import {
  isNativeAuthNext,
  NATIVE_AUTH_ACTIONS,
  NATIVE_AUTH_CALLBACK,
  NATIVE_AUTH_ERROR_QUERY,
  NATIVE_AUTH_SUCCESS_QUERY,
  nativeAuthErrorCode,
  PKCE_VALUE,
  type NativeAuthAction,
} from '../../src/contracts/nativeAuth.ts'
import type { NativeAuthSessionMessage } from '../../src/contracts/nativeBridge.ts'
import { APP_URL } from './navigation'

/** The SecureStore key of the one sign-in the shell has in flight. */
export const PENDING_AUTH_KEY = 'stlquest.native-auth.pending'

/** Longer than the server gives the provider, so the shell never drops a sign-in the server would still answer. */
const PROVIDER_MILLISECONDS = 15 * 60 * 1000
/** As long as the server keeps an answer, so a stored answer is dropped once nobody could collect it. */
const EXCHANGE_MILLISECONDS = 3 * 60 * 1000

export type AuthSessionRequest = Omit<NativeAuthSessionMessage, 'type'>

/** What the system browser handed back, with the verifier that collects it. */
export type NativeAuthAnswer = { id: string; token: string; verifier: string; next: string }

/**
 * The sign-in the shell has in flight, kept in SecureStore so it survives the system dropping the app while the person is
 * at the provider. Once the browser answers, `answer` holds it until the web view collects it.
 */
export type PendingNativeAuth = AuthSessionRequest & { challenge: string; verifier: string; expiresAt: number; answer?: NativeAuthAnswer }

const PROVIDERS = new Set<string>(SOCIAL_AUTH_PROVIDERS)
const ACTIONS = new Set<string>(NATIVE_AUTH_ACTIONS)
const ANSWER_VALUE = /^[\w-]{32,128}$/

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function sessionRequest(value: Record<string, unknown>): AuthSessionRequest | null {
  const { action, provider, next, requestSignUp } = value
  if (typeof action !== 'string' || !ACTIONS.has(action) || typeof provider !== 'string' || !PROVIDERS.has(provider)) return null
  if (typeof next !== 'string' || !isNativeAuthNext(next) || typeof requestSignUp !== 'boolean') return null
  return { action: action as NativeAuthAction, provider: provider as SocialAuthProvider, next, requestSignUp }
}

/** The page's request for a provider in the system browser, or null for any other message. */
export function parseAuthSessionMessage(data: string): AuthSessionRequest | null {
  try {
    const message = record(JSON.parse(data))
    return message?.type === 'auth-session' ? sessionRequest(message) : null
  } catch {
    return null
  }
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** Base64url without padding, the encoding PKCE values travel in. */
export function base64url(bytes: Uint8Array) {
  let encoded = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const [a = 0, b = 0, c = 0] = [bytes[index], bytes[index + 1], bytes[index + 2]]
    const chunk = (a << 16) | (b << 8) | c
    const length = Math.min(4, Math.ceil(((bytes.length - index) * 8) / 6))
    for (let digit = 0; digit < length; digit++) encoded += BASE64URL[(chunk >> (18 - digit * 6)) & 63]
  }
  return encoded
}

/**
 * Starts a pending sign-in with a fresh PKCE pair: 32 random bytes as the verifier, which never leaves the shell until the
 * web view collects the answer, and the SHA-256 of it as the challenge the server holds the answer under.
 */
export async function pendingNativeAuth(
  request: AuthSessionRequest,
  randomBytes: (count: number) => Uint8Array,
  sha256: (value: string) => Promise<Uint8Array>,
  now = Date.now(),
): Promise<PendingNativeAuth> {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(await sha256(verifier))
  return { ...request, challenge, verifier, expiresAt: now + PROVIDER_MILLISECONDS }
}

/** The page the system browser opens, which starts the provider's sign-in for the shell. */
export function nativeAuthStartUrl(pending: PendingNativeAuth, appUrl = APP_URL) {
  const url = new URL('native-auth', appUrl)
  url.search = new URLSearchParams({
    action: pending.action,
    challenge: pending.challenge,
    next: pending.next,
    provider: pending.provider,
    ...(pending.requestSignUp ? { requestSignUp: 'true' } : {}),
  }).toString()
  return url.toString()
}

/** Whether `url` is the system browser's answer to this shell's sign-ins, before anything checks it. */
export function isNativeAuthCallback(url: string) {
  const parsed = URL.parse(url)
  const callback = new URL(NATIVE_AUTH_CALLBACK)
  return parsed?.protocol === callback.protocol && parsed.host === callback.host && parsed.pathname === callback.pathname
}

/**
 * Reads the system browser's answer against the sign-in in flight. An answer that names another challenge, or arrives with
 * no sign-in in flight, is ignored, so an old answer Android hands over again on a later launch, or one another app sends
 * to the scheme, leaves the sign-in in flight alone. An answer that names the challenge but not the rest of the request is
 * refused.
 */
export function readNativeAuthCallback(
  url: string,
  pending: PendingNativeAuth | null,
  now = Date.now(),
): { kind: 'answer'; pending: PendingNativeAuth } | { kind: 'refused'; error: string } | { kind: 'ignored' } {
  const query = URL.parse(url)?.searchParams
  if (!query || !isNativeAuthCallback(url) || !pending || query.get('challenge') !== pending.challenge) return { kind: 'ignored' }
  const repeats = query.get('action') === pending.action && query.get('next') === pending.next && query.get('provider') === pending.provider
  if (!repeats) return { kind: 'refused', error: 'authentication_failed' }
  const id = query.get('id')
  const token = query.get('token')
  if (!id || !token || !ANSWER_VALUE.test(id) || !ANSWER_VALUE.test(token)) {
    return { kind: 'refused', error: nativeAuthErrorCode(query.get('error') ?? undefined) }
  }
  const answer = { id, token, verifier: pending.verifier, next: pending.next }
  return { kind: 'answer', pending: { ...pending, answer, expiresAt: now + EXCHANGE_MILLISECONDS } }
}

/** The pending sign-in SecureStore held, or null when there is none, it lapsed, or it is not one this shell wrote. */
export function parsePendingNativeAuth(value: string | null, now = Date.now()): PendingNativeAuth | null {
  try {
    const stored = record(value ? JSON.parse(value) : null)
    const request = stored && sessionRequest(stored)
    if (!stored || !request || typeof stored.expiresAt !== 'number' || stored.expiresAt <= now) return null
    const { challenge, verifier } = stored
    if (typeof challenge !== 'string' || !PKCE_VALUE.test(challenge) || typeof verifier !== 'string' || !PKCE_VALUE.test(verifier))
      return null
    const answer = record(stored.answer)
    const pending: PendingNativeAuth = { ...request, challenge, verifier, expiresAt: stored.expiresAt }
    if (!answer) return stored.answer === undefined ? pending : null
    const { id, token } = answer
    if (typeof id !== 'string' || !ANSWER_VALUE.test(id) || typeof token !== 'string' || !ANSWER_VALUE.test(token)) return null
    return { ...pending, answer: { id, token, verifier, next: request.next } }
  } catch {
    return null
  }
}

function apiPath(path: string, appUrl: string) {
  return new URL(`api/auth/native-auth-token/${path}`, appUrl).pathname
}

/** Whether the web view loaded the exchange endpoint itself, which only an error page there does: the post landed nowhere. */
export function isNativeAuthExchange(url: string, appUrl = APP_URL) {
  return URL.parse(url)?.pathname === apiPath('exchange', appUrl)
}

/**
 * Collects the answer with a top-level form post from the web view, so the web view stores the session cookie the server
 * sets and lands where the sign-in started, or back on sign-in with the refusal.
 */
export function nativeAuthExchangeScript(answer: NativeAuthAnswer, appUrl = APP_URL) {
  const fields = JSON.stringify({ id: answer.id, token: answer.token, verifier: answer.verifier, navigation: '1' })
  return `(() => {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = ${JSON.stringify(apiPath('exchange', appUrl))};
  for (const [name, value] of Object.entries(${fields})) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.documentElement.append(form);
  form.submit();
})(); true;`
}

/**
 * How collecting `answer` went, read from the first page the web view loads after the form post. It was refused only when
 * that page is the refusal; any other page counts as collected, since a page that redirects, such as an invite the sign-up
 * already joined, drops the outcome from the address.
 */
export function nativeAuthLanding(url: string, answer: NativeAuthAnswer): 'collected' | 'refused' {
  return URL.parse(url)?.searchParams.get(NATIVE_AUTH_ERROR_QUERY) === answer.id ? 'refused' : 'collected'
}

/**
 * Spends the collected answer, so nobody, this shell included, collects it again, then takes the outcome out of the
 * address and reloads, so the page renders with the session it now holds.
 */
export function nativeAuthConsumeScript(answer: NativeAuthAnswer, appUrl = APP_URL) {
  const body = JSON.stringify(JSON.stringify({ id: answer.id, token: answer.token, verifier: answer.verifier }))
  return `(() => {
  const settled = new URL(location.href);
  settled.searchParams.delete(${JSON.stringify(NATIVE_AUTH_SUCCESS_QUERY)});
  settled.searchParams.delete(${JSON.stringify(NATIVE_AUTH_ERROR_QUERY)});
  const reload = () => location.replace(settled.href);
  fetch(${JSON.stringify(apiPath('consume', appUrl))}, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: ${body},
  }).then(reload, reload);
})(); true;`
}
