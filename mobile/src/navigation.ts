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
const EXTERNAL_PROTOCOLS = new Set([...WEB_PROTOCOLS, 'mailto:', 'tel:'])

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

type ExternalOpenStrategy = 'system' | 'in-app-browser'

/**
 * An external link opens in the operating system when a handler exists. A web page also lists the in-app browser as a
 * fallback, so a device that cannot hand the link to the system still reaches the page instead of a dead end.
 */
export function externalOpenStrategies(url: string, canOpenWithSystem: boolean): ExternalOpenStrategy[] {
  const strategies: ExternalOpenStrategy[] = []
  if (canOpenWithSystem) strategies.push('system')
  if (WEB_PROTOCOLS.has(URL.parse(url)?.protocol ?? '')) strategies.push('in-app-browser')
  return strategies
}

/**
 * Whether an HTTP error belongs to the page itself rather than one of its resources, so only the page's own failure takes
 * it down. The fragment is ignored because it sends no request.
 */
export function isMainFrameHttpError(errorUrl: string, statusCode: number, mainFrameUrl: string | null) {
  if (statusCode < 400 || mainFrameUrl === null) return false
  return documentKey(errorUrl) === documentKey(mainFrameUrl)
}

function documentKey(url: string) {
  const parsed = URL.parse(url)
  return parsed ? `${parsed.origin}${parsed.pathname}${parsed.search}` : url
}

/** Moves the page to an internal `url` with a top-level navigation, which keeps the cross-document history. */
export function applicationNavigationScript(url: string) {
  const decision = classifyNavigation(url)
  if (decision.kind !== 'internal') return null
  return `window.location.assign(${JSON.stringify(decision.url)}); true;`
}
