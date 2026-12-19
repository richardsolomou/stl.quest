import crypto from 'node:crypto'
import { z } from 'zod'
import { normalizeEmail } from '../core/identity'
import { signClaims, verifyClaims } from './signedClaims'

const PURPOSE = 'stlquest-stage-email-unsubscribe'

const id = z.string().min(1).max(200)
const claimsSchema = z.strictObject({ workspaceId: id, requestId: id, address: z.string().length(22), expiresAt: z.number().int() })

/** The claims an unsubscribe link carries: the request it stops emails for, and a digest of the address it was sent to. */
export type UnsubscribeClaims = { workspaceId: string; requestId: string; address: string }

/**
 * A digest of an address, so the link names the address it was sent to without showing it. Keyed with the deployment's
 * secret, so nobody can test a guessed address against a link.
 */
export function unsubscribeAddress(secret: string, email: string) {
  return crypto
    .createHmac('sha256', secret)
    .update(`stlquest-unsubscribe-address:${normalizeEmail(email)}`)
    .digest('base64url')
    .slice(0, 22)
}

/**
 * The token of the link that stops a contact's stage emails about one request. It never expires, since an old email's
 * link must keep working, and it only works for the address it was sent to: once the contact's address changes, it does
 * nothing.
 */
export function signUnsubscribeToken(secret: string, workspaceId: string, requestId: string, email: string) {
  const { payload, signature } = signClaims(secret, PURPOSE, {
    workspaceId,
    requestId,
    address: unsubscribeAddress(secret, email),
    expiresAt: Number.MAX_SAFE_INTEGER,
  })
  return `${payload}.${signature}`
}

/** The claims a token was signed with, or undefined when it was altered or signed by another deployment. */
export function verifyUnsubscribeToken(secret: string, token: string): UnsubscribeClaims | undefined {
  const [payload, signed, ...rest] = token.split('.')
  if (!payload || !signed || rest.length > 0) return undefined
  const claims = verifyClaims(secret, PURPOSE, claimsSchema, payload, signed, Date.now())
  return claims && { workspaceId: claims.workspaceId, requestId: claims.requestId, address: claims.address }
}
