import type { NativePlatform } from './nativeBridge'

/** A PKCE verifier or challenge as native sign-in sends it: 32 random bytes, base64url without padding. */
export const PKCE_VALUE = /^[\w-]{43}$/

/** Query parameters that report a native sign-in's outcome to the page that resumes it. */
export const NATIVE_AUTH_SUCCESS_QUERY = '__native_auth'
export const NATIVE_AUTH_ERROR_QUERY = '__native_auth_error'

/** A refusal as the shell is told it: a short machine-readable code, such as a provider's `access_denied`. */
export const NATIVE_AUTH_ERROR_CODE = /^[a-z0-9_]{1,100}$/

const NEXT_MAX_LENGTH = 2048
const PROBE_ORIGIN = 'https://native-auth.invalid'

/**
 * Whether `value` may be where a native sign-in lands: a path inside the application, before its base path, that does
 * not already carry an outcome. Anything the URL parser would move to another origin, such as `//host` or `/\host`, is refused.
 */
export function isNativeAuthNext(value: string) {
  if (!value.startsWith('/') || value.length > NEXT_MAX_LENGTH) return false
  try {
    const parsed = new URL(value, PROBE_ORIGIN)
    return (
      parsed.origin === PROBE_ORIGIN &&
      !parsed.searchParams.has(NATIVE_AUTH_SUCCESS_QUERY) &&
      !parsed.searchParams.has(NATIVE_AUTH_ERROR_QUERY)
    )
  } catch {
    return false
  }
}

/**
 * The query of a link's `next` that names its intent: the server's single-use record of which account asked for the link.
 * It travels inside `next` because every shell already carries and proves that field unchanged, so a shell installed
 * before intents existed needs no update.
 */
const NATIVE_AUTH_LINK_QUERY = '__native_auth_link'

/** `next` for a link the page asks the shell for, naming the intent the server gave the page. */
export function nativeLinkNext(next: string, intent: string) {
  const target = new URL(next, PROBE_ORIGIN)
  target.searchParams.set(NATIVE_AUTH_LINK_QUERY, intent)
  return `${target.pathname}${target.search}${target.hash}`
}

/** Where a link lands and the intent it names, or null for one a page from before intents asked for. */
export function readNativeLinkNext(value: string) {
  const target = new URL(value, PROBE_ORIGIN)
  const intent = target.searchParams.get(NATIVE_AUTH_LINK_QUERY)
  if (intent === null) return { next: value, intent }
  target.searchParams.delete(NATIVE_AUTH_LINK_QUERY)
  return { next: `${target.pathname}${target.search}${target.hash}`, intent }
}

/** What a shell may ask the system browser for: a sign-in, or a provider to link to the account its WebView holds. */
export const NATIVE_AUTH_ACTIONS = ['link', 'sign-in'] as const
export type NativeAuthAction = (typeof NATIVE_AUTH_ACTIONS)[number]

/** A provider's refusal as the shell is told it: a short machine-readable code, or a generic one for anything else. */
export function nativeAuthErrorCode(value: string | undefined) {
  return value && NATIVE_AUTH_ERROR_CODE.test(value) ? value : 'authentication_failed'
}

/**
 * Where the system browser hands control back to the app once the provider has answered: an https page on the site that
 * only the real app receives, through the iOS authentication session's https callback (which the `webcredentials`
 * association allows) or an Android Auth Tab. It carries the attempt's id, and either why it was refused or a single-use
 * completion code. The shell collects with that code, the token its start was given and the PKCE verifier it never shares,
 * so a real app that sent its provider address to someone else's browser never receives the code that collects their sign-in.
 */
export const NATIVE_AUTH_RETURN_PATH = '/native-auth/return'

/** The query of the return: which attempt the provider answered, why it was refused, or the code that completes it. */
export const NATIVE_AUTH_RETURN_ATTEMPT = 'attempt'
export const NATIVE_AUTH_RETURN_ERROR = 'error'
export const NATIVE_AUTH_RETURN_CODE = 'code'

/**
 * Pages whose address belongs to the app's sign-in, so analytics never see it: the return holds a completion code, and the
 * retired `/native-auth` page an older shell opened held an exchange token or an invitation in its `next`.
 */
export function isNativeAuthPage(pathname: string) {
  return pathname === NATIVE_AUTH_RETURN_PATH || pathname === '/native-auth'
}

/** What a native sign-in start asks for. The app's attestation covers every field, so a proof fits exactly one start. */
export type NativeAuthStart = {
  platform: NativePlatform
  /** The site's origin, so a proof made for one deployment never starts a sign-in on another. */
  origin: string
  /** The single-use nonce the server issued for this start. */
  nonce: string
  action: NativeAuthAction
  provider: string
  next: string
  requestSignUp: boolean
  /** The PKCE challenge of the verifier only the shell holds, which collects the answer. */
  challenge: string
}

/**
 * The exact text a start's attestation covers, which the shell and the server each build from the same fields. App Attest
 * signs over its SHA-256; Play Integrity's request hash is its SHA-256 in hex.
 */
export function nativeAuthStartClientData(start: NativeAuthStart) {
  return JSON.stringify([
    'stlquest-native-auth-start',
    1,
    start.platform,
    start.origin,
    start.nonce,
    start.action,
    start.provider,
    start.next,
    start.requestSignUp,
    start.challenge,
  ])
}

/** The challenge an iOS shell attests a new App Attest key with: this site and a nonce the server issued for it. */
export function nativeAuthKeyClientData(key: { origin: string; nonce: string; keyId: string }) {
  return JSON.stringify(['stlquest-native-auth-key', 1, key.origin, key.nonce, key.keyId])
}
