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

/** What a shell may ask the system browser for: a sign-in, or a provider to link to the account its WebView holds. */
export const NATIVE_AUTH_ACTIONS = ['link', 'sign-in'] as const
export type NativeAuthAction = (typeof NATIVE_AUTH_ACTIONS)[number]

/** Where the system browser hands its answer back: the scheme the shell registers in `mobile/app.json`. */
export const NATIVE_AUTH_CALLBACK = 'stlquest://native-auth'

const ERROR_CODE = /^[a-z0-9_]{1,100}$/

/** A provider's refusal as the shell is told it: a short machine-readable code, or a generic one for anything else. */
export function nativeAuthErrorCode(value: string | undefined) {
  return value && ERROR_CODE.test(value) ? value : 'authentication_failed'
}

export type NativeAuthRequest = { action: NativeAuthAction; challenge: string; next: string; provider: string }

/**
 * The shell's address with the provider's answer: the id and token the shell collects with its verifier, or the reason
 * it was refused. The request it repeats lets the shell match the answer to the sign-in it started.
 */
export function nativeAuthCallback(request: NativeAuthRequest, answer: { id: string; token: string } | { error?: string }) {
  const callback = new URL(NATIVE_AUTH_CALLBACK)
  callback.search = new URLSearchParams({
    action: request.action,
    challenge: request.challenge,
    next: request.next,
    provider: request.provider,
    ...('token' in answer ? { id: answer.id, token: answer.token } : { error: nativeAuthErrorCode(answer.error) }),
  }).toString()
  return callback.toString()
}
