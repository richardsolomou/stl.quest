import { createPrivateKey, sign } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type KeyInput } from 'jose'
import { z } from 'zod'
import type { AppleProviderConfig } from '../core/auth'
import { readLimitedBody } from './readLimitedBody'

export const APPLE_AUTH_ORIGIN = 'https://appleid.apple.com'
const APPLE_REVOKE_URL = `${APPLE_AUTH_ORIGIN}/auth/revoke`
// Fetched on first use and cached by `jose`, which refetches when a notification names a key it has not seen.
const APPLE_JWKS = createRemoteJWKSet(new URL(`${APPLE_AUTH_ORIGIN}/auth/keys`))
// Apple refuses a client secret that lives longer than six months.
const CLIENT_SECRET_SECONDS = 180 * 24 * 60 * 60
const REVOKE_TIMEOUT_MS = 10_000
const NOTIFICATION_BODY_LIMIT = 32 * 1024

type AppleSigningKey = Pick<AppleProviderConfig, 'clientId' | 'clientSecret' | 'teamId' | 'keyId'>

/**
 * The team's `.p8` key. It pastes as the file's contents, on one line or with its line breaks escaped as `\n`, so only
 * the base64 between the markers is read.
 */
function appleSigningKey(pem: string) {
  const der = pem
    .replaceAll('\\n', '\n')
    .replaceAll(/-----(?:BEGIN|END) PRIVATE KEY-----/g, '')
    .replaceAll(/\s/g, '')
  const key = createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' })
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('An Apple key signs with ES256, on the P-256 curve')
  return key
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/**
 * The client secret Apple asks for instead of a static one: a JWT signed with the team's key. It is signed in step with
 * each request to Apple, never kept, so none outlives Apple's six-month limit however long the server runs.
 */
export function appleClientSecret(config: AppleSigningKey, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000)
  const header = base64url({ alg: 'ES256', kid: config.keyId })
  const claims = base64url({
    iss: config.teamId,
    iat: issuedAt,
    exp: issuedAt + CLIENT_SECRET_SECONDS,
    aud: APPLE_AUTH_ORIGIN,
    sub: config.clientId,
  })
  // A JWS carries an ES256 signature as the two raw 32-byte halves, not DER.
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: appleSigningKey(config.clientSecret),
    dsaEncoding: 'ieee-p1363',
  })
  return `${header}.${claims}.${signature.toString('base64url')}`
}

// Apple's answers that this client can never revoke the token: it expired, was already revoked, or was issued to another
// Services ID, as every token is after the Services ID or team changes. Anything else, a retry may still confirm.
const UNKNOWN_TOKEN_ERRORS = new Set(['invalid_grant', 'unauthorized_client'])

async function appleErrorCode(response: Response) {
  try {
    const { error } = (await response.json()) as { error?: unknown }
    return typeof error === 'string' ? error : undefined
  } catch {
    return undefined
  }
}

/**
 * Ends the grant behind `token` at Apple, as Apple asks before an account is deleted. Answers `unknown-token` when Apple
 * refuses the token as one this client can never revoke, and throws whenever a retry could still end the grant: Apple
 * unreachable or failing, or refusing these credentials.
 */
export async function revokeAppleToken(
  config: AppleSigningKey,
  token: { token: string; type: 'access_token' | 'refresh_token' },
  fetcher: typeof fetch = fetch,
): Promise<'revoked' | 'unknown-token'> {
  const response = await fetcher(APPLE_REVOKE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: appleClientSecret(config),
      token: token.token,
      token_type_hint: token.type,
    }).toString(),
    signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
  })
  if (response.ok) {
    await response.body?.cancel()
    return 'revoked'
  }
  let error: string | undefined
  if (response.status === 400) error = await appleErrorCode(response)
  else await response.body?.cancel()
  if (error && UNKNOWN_TOKEN_ERRORS.has(error)) return 'unknown-token'
  throw new Error(`Apple token revocation failed with HTTP ${response.status}${error ? ` (${error})` : ''}`)
}

/** What Apple tells a server about one of its people. Apple has named account deletion both ways. */
export type AppleAccountEvent = { type: 'consent-revoked' | 'account-deleted' | 'email-disabled' | 'email-enabled'; sub: string }
const EVENT_TYPES: Record<string, AppleAccountEvent['type']> = {
  'consent-revoked': 'consent-revoked',
  'account-delete': 'account-deleted',
  'account-deleted': 'account-deleted',
  'email-disabled': 'email-disabled',
  'email-enabled': 'email-enabled',
}

const notificationBody = z.object({ payload: z.string().min(1) })
// Apple sends `events` as a JSON string inside the signed claims; an object is read the same way.
const notificationEvent = z.object({ type: z.string().min(1), sub: z.string().min(1).max(255) })
const notificationClaims = z.object({
  events: z.union([
    z.string().transform((value, context) => {
      try {
        return JSON.parse(value) as unknown
      } catch {
        context.addIssue({ code: 'custom', message: 'events must be JSON' })
        return z.NEVER
      }
    }),
    z.record(z.string(), z.unknown()),
  ]),
})

const noStore = { 'cache-control': 'no-store' }

/**
 * Answers Apple's server-to-server notification: verifies it is Apple's, for one of `audiences`, and hands a known
 * event to `handle`. An event Apple adds later is acknowledged and ignored, so Apple does not keep resending it. With no
 * audience, because Apple is not configured, the endpoint does not exist.
 */
export async function appleNotificationResponse(
  request: Request,
  handle: (event: AppleAccountEvent) => Promise<void>,
  audiences: string[],
  verificationKey: KeyInput | JWTVerifyGetKey = APPLE_JWKS,
) {
  if (audiences.length === 0) {
    await request.body?.cancel()
    return new Response('Not found', { status: 404, headers: noStore })
  }
  const bytes = await readLimitedBody(request, NOTIFICATION_BODY_LIMIT)
  if (!bytes) return new Response('Payload too large', { status: 413, headers: noStore })
  let event: z.infer<typeof notificationEvent>
  try {
    const { payload } = notificationBody.parse(JSON.parse(new TextDecoder().decode(bytes)))
    const options = { algorithms: ['RS256'], issuer: [APPLE_AUTH_ORIGIN, `${APPLE_AUTH_ORIGIN}/`], audience: audiences }
    const verified =
      typeof verificationKey === 'function'
        ? await jwtVerify(payload, verificationKey, options)
        : await jwtVerify(payload, verificationKey, options)
    event = notificationEvent.parse(notificationClaims.parse(verified.payload).events)
  } catch {
    return new Response('Invalid Apple notification', { status: 400, headers: noStore })
  }
  const type = EVENT_TYPES[event.type]
  if (type) await handle({ type, sub: event.sub })
  return new Response(null, { status: 204, headers: noStore })
}
