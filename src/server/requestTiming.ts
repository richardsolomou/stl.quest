import { createRouter, type AnyRoute } from '@tanstack/react-router'
import { stripBasePath } from '../core/basePath'
import { basePath } from '../basePath'
import { logger } from './logger'
import { activeTelemetry, withServerSpan, type OptionalPostHogTelemetry } from './optionalTelemetry'

/** Long enough that only a stalled request crosses it; storage providers and model uploads routinely take a few seconds. */
const SLOW_MS = 10_000

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** Monitoring calls these all day, and telemetry must not measure its own delivery. */
const UNMEASURED = new Set(['/t/$', '/api/health'])

/** Names a path by the route that serves it, such as `/track/$token`, so a recorded request never carries an ID or a token. */
export function routePatterns(routeTree: AnyRoute) {
  const router = createRouter({ routeTree })
  return (pathname: string) => {
    const leaf = router.matchRoutes(stripBasePath(basePath(), pathname) ?? pathname, {}).at(-1)
    return !leaf || leaf.routeId === '__root__' ? 'unmatched' : leaf.fullPath
  }
}

/** Bounded attributes for a request's answer: no status means it never got one. */
export function requestOutcome(status?: number) {
  if (status === undefined) return { outcome: 'failed', status_class: 'none' }
  return { outcome: status < 400 ? 'success' : status < 500 ? 'refused' : 'error', status_class: `${Math.floor(status / 100)}xx` }
}

type RequestRecord = { method: string; route: string; status: number; durationMs: number }

/** Counts and times a request. API routes log their own answers, so only a slow or failed page is logged here. */
export function recordRequest(
  telemetry: Pick<OptionalPostHogTelemetry, 'count' | 'duration'>,
  { method, route, status, durationMs }: RequestRecord,
) {
  const attributes = { method: METHODS.has(method) ? method : 'other', route, ...requestOutcome(status) }
  telemetry.count('http_server.requests', attributes)
  telemetry.duration('http_server.duration', durationMs, attributes)
  if (route.startsWith('/api/') || (status < 500 && durationMs < SLOW_MS)) return
  logger.warn(
    { event: status >= 500 ? 'page_failed' : 'page_slow', ...attributes, status, duration_ms: Math.round(durationMs) },
    status >= 500 ? 'page failed' : 'page was slow',
  )
}

type RoutePattern = (pathname: string) => string

/** Loaded on first use, because the route tree imports every page. */
let applicationRoutes: Promise<RoutePattern> | undefined
const loadApplicationRoutes = () => (applicationRoutes ??= import('../routeTree.gen').then(({ routeTree }) => routePatterns(routeTree)))

/** The route's pattern, or undefined when it cannot be told, since a request is answered whether or not it is measured. */
async function routeOf(pathname: string, routes: () => Promise<RoutePattern>) {
  try {
    return (await routes())(pathname)
  } catch (error) {
    applicationRoutes = undefined
    logger.warn({ err: error, event: 'request_route_unknown' }, 'could not name a request by its route')
    return undefined
  }
}

/** Runs a page render or an API route inside a span named by its route, and records how it went. Server functions time themselves. */
export async function observeRequest<T extends { response: Response }>(
  { method }: Request,
  pathname: string,
  handle: () => Promise<T>,
  routes = loadApplicationRoutes,
): Promise<T> {
  if (!activeTelemetry()) return handle()
  const route = await routeOf(pathname, routes)
  if (!route || UNMEASURED.has(route)) return handle()
  const startedAt = performance.now()
  let status = 500
  try {
    const result = await withServerSpan('http_request', handle, {
      attributes: { 'http.request.method': method, 'http.route': route },
      result: ({ response }) => ({
        ...requestOutcome(response.status),
        expected: response.status < 500,
        attributes: { 'http.response.status_code': response.status },
      }),
    })
    status = result.response.status
    return result
  } catch (error) {
    if (error instanceof Response) status = error.status
    throw error
  } finally {
    const telemetry = activeTelemetry()
    if (telemetry) recordRequest(telemetry, { method, route, status, durationMs: performance.now() - startedAt })
  }
}
