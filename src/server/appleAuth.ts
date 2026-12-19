import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTVerifyGetKey, type KeyInput } from 'jose'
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
 * The client secret Apple asks for instead of a static one: a short JWT signed with the team's key. The key pastes as
 * the `.p8` file's contents; an environment variable can carry its line breaks as `\n`, and `jose` ignores whitespace.
 */
export async function appleClientSecret(config: AppleSigningKey, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000)
  const key = await importPKCS8(config.clientSecret.replaceAll('\\n', '\n').trim(), 'ES256')
  return await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setSubject(config.clientId)
    .setAudience(APPLE_AUTH_ORIGIN)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + CLIENT_SECRET_SECONDS)
    .sign(key)
}

/** Ends the grant behind `token` at Apple, as Apple asks before an account is deleted; throws unless Apple confirms. */
export async function revokeAppleToken(
  config: AppleSigningKey,
  token: { token: string; type: 'access_token' | 'refresh_token' },
  fetcher: typeof fetch = fetch,
) {
  const response = await fetcher(APPLE_REVOKE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: await appleClientSecret(config),
      token: token.token,
      token_type_hint: token.type,
    }).toString(),
    signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
  })
  await response.body?.cancel()
  if (!response.ok) throw new Error(`Apple token revocation failed with HTTP ${response.status}`)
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
