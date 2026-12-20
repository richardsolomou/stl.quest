import { plausibleEmailAddress } from './email'
import { MAX_USER_NAME_LENGTH, normalizeEmail } from './identity'
import { workflow, type StatusId } from './workflow'

/** Someone without an account who asked for a print, such as a customer an operator entered a request for. */
export type RequestContact = { name: string; email: string }

/**
 * The contact a form names, trimmed and with its email normalized, or undefined when either field is missing or the email
 * is not shaped like one. The server checks the address again, so this only catches mistakes before sending.
 */
export function requestContact(name: string, email: string): RequestContact | undefined {
  const trimmedName = name.trim()
  const normalizedEmail = normalizeEmail(email)
  if (!trimmedName || trimmedName.length > MAX_USER_NAME_LENGTH) return undefined
  if (!plausibleEmailAddress(normalizedEmail)) return undefined
  return { name: trimmedName, email: normalizedEmail }
}

/** The public page of the request whose tracking token this is, below the application's base path. */
export function trackingPath(token: string) {
  return `/track/${encodeURIComponent(token)}`
}

/** The page that stops a contact's emails about one request, below the application's base path. */
export function unsubscribePath(token: string) {
  return `/unsubscribe/${encodeURIComponent(token)}`
}

/** Where the unsubscribe page, and a mail client's one-click unsubscribe (RFC 8058), post to stop the emails. */
export function unsubscribeApiPath(token: string) {
  return `/api${unsubscribePath(token)}`
}

/**
 * Whether an app path (without the base path) is a page whose URL is a link's secret: a request's tracking or unsubscribe
 * page, or the page a public request's confirmation email opens.
 */
export function isSecretLinkPage(pathname: string) {
  return pathname.startsWith('/track/') || pathname.startsWith('/unsubscribe/') || pathname.startsWith('/confirm/')
}

const TRACKING_TOKEN_BYTES = 32

/** An unguessable token for a request's tracking link: 32 random bytes as base64url, 43 characters. */
export function newTrackingToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(TRACKING_TOKEN_BYTES))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

/** Whether a value is shaped like a tracking token, so a malformed link is refused before any lookup. */
export function isTrackingToken(value: string) {
  return /^[\w-]{43}$/.test(value)
}

/**
 * Everything a request's public tracking page shows. It names no member and carries no notes, files, or prices, since
 * anyone holding the link sees it.
 */
export type TrackedRequest = {
  name: string
  quantity: number
  hasCover: boolean
  stages: { id: StatusId; count: number }[]
  archived: boolean
  workspace: { name: string; hasLogo: boolean }
}

/** How many of a request's copies sit in each stage, in workflow order, with every stage listed. */
export function trackingStages(counts: Record<StatusId, number>): TrackedRequest['stages'] {
  return workflow.statuses.map(({ id }) => ({ id, count: counts[id] ?? 0 }))
}
