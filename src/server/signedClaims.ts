import crypto from 'node:crypto'
import type { z } from 'zod'

function signature(secret: string, purpose: string, payload: string) {
  return crypto.createHmac('sha256', secret).update(`${purpose}:${payload}`).digest('base64url')
}

/**
 * `claims` as a base64url payload and its signature. The purpose goes into the signature, so a token signed for one use
 * never verifies for another.
 */
export function signClaims(secret: string, purpose: string, claims: object) {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return { payload, signature: signature(secret, purpose, payload) }
}

/** The claims `payload` carries, or undefined when it was altered, signed by another deployment or for another purpose, or has expired. */
export function verifyClaims<Claims extends { expiresAt: number }>(
  secret: string,
  purpose: string,
  schema: z.ZodType<Claims>,
  payload: string,
  signed: string,
  now: number,
) {
  // Compared as text: decoding first would accept other spellings of the same bytes, since base64url's last character
  // carries unused bits.
  const expected = Buffer.from(signature(secret, purpose, payload))
  const given = Buffer.from(signed)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const claims = schema.safeParse(parsed)
  return claims.success && now <= claims.data.expiresAt ? claims.data : undefined
}
