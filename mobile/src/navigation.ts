import { parseNativeDownload } from '../../src/contracts/nativeBridge.ts'

/**
 * The one server this shell shows, as an origin and base path. Release 1 shows the hosted service; a development build can
 * point at another server with `EXPO_PUBLIC_APP_URL`, such as `http://10.0.2.2:3000/` from the Android emulator.
 */
const HOSTED_APP_URL = 'https://stl.quest/'

export function resolveApplicationUrl(configured = process.env.EXPO_PUBLIC_APP_URL) {
  const parsed = URL.parse(configured || HOSTED_APP_URL)
  if (!parsed || !WEB_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('EXPO_PUBLIC_APP_URL must be an HTTP URL without credentials, query, or fragment.')
  }
  if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
  return parsed.href
}

const WEB_PROTOCOLS = new Set(['http:', 'https:'])
/**
 * The schemes of the slicers `src/core/slicers.ts` opens a file in. They are desktop apps, so a phone usually says it has
 * none. The shell's typecheck leaves out the web's core, so a test keeps this list in step with it.
 */
export const SLICER_PROTOCOLS = ['orcaslicer:']
const EXTERNAL_PROTOCOLS = new Set([...WEB_PROTOCOLS, 'mailto:', 'tel:', ...SLICER_PROTOCOLS])

export const APP_URL = resolveApplicationUrl()

type NavigationDecision = { kind: 'internal'; url: string } | { kind: 'external'; url: string } | { kind: 'blocked' }

/** Whether `url` stays in the app (the configured server under its base path), leaves for another app, or goes nowhere. */
export function classifyNavigation(url: string, appUrl = APP_URL): NavigationDecision {
  const parsed = URL.parse(url)
  if (!parsed || parsed.username || parsed.password) return { kind: 'blocked' }
  const app = new URL(appUrl)
  const basePath = app.pathname.slice(0, -1)
  if (parsed.origin === app.origin && (parsed.pathname === basePath || parsed.pathname.startsWith(app.pathname))) {
    return { kind: 'internal', url: parsed.href }
  }
  return EXTERNAL_PROTOCOLS.has(parsed.protocol) ? { kind: 'external', url: parsed.href } : { kind: 'blocked' }
}

/**
 * What to do with a request the web view is about to load. A frame inside the page loads what the page asked for, which
 * the content security policy already limits. Android's blocking path sends no `isTopFrame`, so a request without the
 * flag counts as top level.
 */
export function requestDecision(
  { url, isTopFrame }: { url: string; isTopFrame?: boolean },
  appUrl = APP_URL,
): NavigationDecision | { kind: 'frame' } {
  return isTopFrame === false ? { kind: 'frame' } : classifyNavigation(url, appUrl)
}

/**
 * Whether the main document is a web page outside the app. Android loads a request anyway when the app takes longer than
 * a quarter second to decide on it, so the shell checks every document that starts loading as well.
 */
export function leftTheApp(url: string, appUrl = APP_URL) {
  return WEB_PROTOCOLS.has(URL.parse(url)?.protocol ?? '') && classifyNavigation(url, appUrl).kind !== 'internal'
}

/**
 * The address to download natively with the web view's session, or null. iOS hands a download to the shell, and the
 * session's cookies go only to the app's own server.
 */
export function nativeDownloadUrl(url: string, appUrl = APP_URL) {
  const decision = classifyNavigation(url, appUrl)
  return decision.kind === 'internal' ? decision.url : null
}

/** The file of the app a page's message asks for, or null for any other message or address. */
export function requestedDownload(message: string, appUrl = APP_URL) {
  const asked = parseNativeDownload(message)
  return asked && nativeDownloadUrl(asked.url, appUrl)
}

type ExternalOpenStrategy = 'system' | 'in-app-browser'

/**
 * The ways to try an external link, in order. The system goes first, since asking it whether it can open a link first
 * answers no on Android 11 and later for any scheme the manifest does not query. A web page falls back to the in-app
 * browser, so a device that cannot hand the link to the system still reaches the page instead of a dead end.
 */
export function externalOpenStrategies(url: string): ExternalOpenStrategy[] {
  return WEB_PROTOCOLS.has(URL.parse(url)?.protocol ?? '') ? ['system', 'in-app-browser'] : ['system']
}

/**
 * Whether the main document's HTTP status means the server could not answer, such as a proxy's 502 during a deploy. The
 * application renders its own page for every other status, a 404 included. Both platforms report only main-frame errors.
 */
export function isServerFailure(statusCode: number) {
  return statusCode >= 500
}

/** Moves the page to an internal `url` with a top-level navigation, which keeps the cross-document history. */
export function applicationNavigationScript(url: string) {
  const decision = classifyNavigation(url)
  if (decision.kind !== 'internal') return null
  return `window.location.assign(${JSON.stringify(decision.url)}); true;`
}
