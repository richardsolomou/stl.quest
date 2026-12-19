import crypto from 'node:crypto'
import { z } from 'zod'
import { PUBLIC_FORM_TOKEN_TTL_MS, PUBLIC_UPLOAD_LIMITS } from '../core/requestForm'
import { fixedWindowLimiter } from './rateLimit'
import { signClaims, verifyClaims } from './signedClaims'

/** Quotes one visitor may ask for a minute: enough to try every material and quantity, too few to scrape the price list. */
export const PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE = 30
/** Quotes one workspace answers a minute from everyone together, so many addresses cannot drown it either. */
export const PUBLIC_QUOTES_PER_WORKSPACE_PER_MINUTE = 300

export type PublicLimit = { allowed: true } | { allowed: false; retryAfterSeconds: number }

/** Requests one visitor address may submit in ten minutes, across every form: a few corrections, never a flood. */
export const PUBLIC_SUBMISSIONS_PER_CLIENT = 5
/** Requests one workspace's form takes in ten minutes from everyone together, ahead of its own daily limit. */
export const PUBLIC_SUBMISSIONS_PER_WORKSPACE = 30
const SUBMISSION_WINDOW_MS = 10 * 60_000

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
 * Limits submissions to public forms per visitor address, and per workspace separately, so a submission spends the
 * workspace's share only once it passed the honeypot and the captcha.
 */
export function publicSubmissionLimiter(now: () => number = Date.now) {
  return {
    client: fixedWindowLimiter(PUBLIC_SUBMISSIONS_PER_CLIENT, SUBMISSION_WINDOW_MS, now),
    workspace: fixedWindowLimiter(PUBLIC_SUBMISSIONS_PER_WORKSPACE, SUBMISSION_WINDOW_MS, now),
  }
}

/** Where a Turnstile widget's token is checked, from the server, with the workspace's secret key. */
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** Whether a captcha token a visitor's widget produced is genuine and unused, checked with the workspace's secret key. */
export type CaptchaVerifier = (secretKey: string, token: string, remoteIp: string) => Promise<boolean>

export const turnstileVerifier: CaptchaVerifier = async (secretKey, token, remoteIp) => {
  const body = new URLSearchParams({ secret: secretKey, response: token })
  if (remoteIp !== 'unknown') body.set('remoteip', remoteIp)
  const response = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(10_000) })
  if (!response.ok) return false
  const result = (await response.json().catch(() => undefined)) as { success?: unknown } | undefined
  return result?.success === true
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

const TOKEN_PURPOSE = 'stlquest-public-form'

/**
 * The token a workspace's public form page hands its visitor, which every model upload to that form must carry. It ties the
 * upload to the workspace whose page was opened and stops working after a few hours, so uploads only come from the page.
 */
export function signPublicFormToken(secret: string, workspaceId: string, now = Date.now()) {
  const { payload, signature } = signClaims(secret, TOKEN_PURPOSE, { workspaceId, expiresAt: now + PUBLIC_FORM_TOKEN_TTL_MS })
  return `${payload}.${signature}`
}

/** The workspace a token was issued for, or undefined when it was altered, signed by another deployment, or has expired. */
export function verifyPublicFormToken(secret: string, token: string, now = Date.now()) {
  const [payload, signed, ...rest] = token.split('.')
  if (!payload || !signed || rest.length > 0) return undefined
  return verifyClaims(secret, TOKEN_PURPOSE, tokenSchema, payload, signed, now)?.workspaceId
}
