import crypto from 'node:crypto'
import { z } from 'zod'
import { PUBLIC_FORM_TOKEN_TTL_MS, PUBLIC_UPLOAD_LIMITS } from '../core/requestForm'
import { fixedWindowLimiter } from './rateLimit'

/** Quotes one visitor may ask for a minute: enough to try every material and quantity, too few to scrape the price list. */
export const PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE = 30
/** Quotes one workspace answers a minute from everyone together, so many addresses cannot drown it either. */
export const PUBLIC_QUOTES_PER_WORKSPACE_PER_MINUTE = 300

export type PublicLimit = { allowed: true } | { allowed: false; retryAfterSeconds: number }

/**
 * Limits the public form per visitor address and per workspace. It counts in memory, so each replica holds its own
 * share; a visitor over its limit does not use up the workspace's.
 */
export function publicFormLimiter(now: () => number = Date.now) {
  const perClient = fixedWindowLimiter(PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE, 60_000, now)
  const perWorkspace = fixedWindowLimiter(PUBLIC_QUOTES_PER_WORKSPACE_PER_MINUTE, 60_000, now)
  return (workspaceId: string, client: string): PublicLimit => {
    const byClient = perClient(client)
    return byClient.allowed ? perWorkspace(workspaceId) : byClient
  }
}

/**
 * The visitor's address as the proxy nearest the application saw it: the last `X-Forwarded-For` hop, which that proxy
 * appended, then `X-Real-IP`, then the connection's own address. Earlier hops come from the client and could be anything,
 * so a visitor cannot pick a fresh address per request. Behind more than one proxy, visitors share the outer proxy's
 * address, which only makes the per-visitor limits stricter.
 */
export function clientAddress(request: Request) {
  return (
    request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    // srvx gives the socket's address on Node; a plain Request has none.
    (request as Request & { ip?: string }).ip ||
    'unknown'
  )
}

/** An opaque key for a visitor's address, so the workspace can count guest uploads per visitor without storing the address. */
export function guestClientKey(secret: string, address: string) {
  return crypto.createHmac('sha256', secret).update(`stlquest-guest-client:${address}`).digest('base64url')
}

/** Model uploads one visitor address may start, across every workspace, before it waits for the next window. */
export function publicUploadLimiter(now: () => number = Date.now) {
  const { uploads, windowMs } = PUBLIC_UPLOAD_LIMITS.perClient
  return fixedWindowLimiter(uploads, windowMs, now)
}

const tokenSchema = z.strictObject({ workspaceId: z.string().min(1).max(200), expiresAt: z.number().int() })

function tokenSignature(secret: string, payload: string) {
  return crypto.createHmac('sha256', secret).update(`stlquest-public-form:${payload}`).digest('base64url')
}

/**
 * The token a workspace's public form page hands its visitor, which every model upload to that form must carry. It ties the
 * upload to the workspace whose page was opened and stops working after a few hours, so uploads only come from the page.
 */
export function signPublicFormToken(secret: string, workspaceId: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ workspaceId, expiresAt: now + PUBLIC_FORM_TOKEN_TTL_MS })).toString('base64url')
  return `${payload}.${tokenSignature(secret, payload)}`
}

/** The workspace a token was issued for, or undefined when it was altered, signed by another deployment, or has expired. */
export function verifyPublicFormToken(secret: string, token: string, now = Date.now()) {
  const [payload, signed, ...rest] = token.split('.')
  if (!payload || !signed || rest.length > 0) return undefined
  // Compared as text: decoding first would accept other spellings of the same bytes.
  const expected = Buffer.from(tokenSignature(secret, payload))
  const given = Buffer.from(signed)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
  const claims = tokenSchema.safeParse(parsed)
  return claims.success && now <= claims.data.expiresAt ? claims.data.workspaceId : undefined
}
