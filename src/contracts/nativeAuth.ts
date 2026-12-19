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
