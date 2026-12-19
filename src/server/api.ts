import { API_TOKEN_PREFIX, apiScopeAllows, type ApiTokenScope } from '../core/apiTokens'
import { API_ERROR_CODES, apiErrorCode, type ApiErrorCode } from '../core/api'
import { app, hashToken } from './app'
import { serverMessages } from './locale'
import { logger } from './logger'
import { fixedWindowLimiter } from './rateLimit'
import { withRequestContext } from './requestContext'

/** Generous for scripts and agents that page through a board, and still a brake on a runaway loop. */
const takeRequest = fixedWindowLimiter(120, 60_000)

export type ApiContext = NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof app>>['apiWorkspace']>>>
type ApiHandler = (context: ApiContext, input: { request: Request; params: Record<string, string> }) => Promise<Response>

export function apiError(code: ApiErrorCode, message: string, headers?: Record<string, string>) {
  return Response.json({ error: { code, message } }, { status: API_ERROR_CODES[code], headers })
}

/**
 * Finds the workspace of an API call from its Bearer token alone; cookies are never read, so a browser cannot be made
 * to call the API as its user. The token is rate limited before it is looked up. A Response is a refusal to send back.
 */
export async function apiWorkspace(request: Request) {
  const text = serverMessages().server.api
  const unauthorized = apiError('unauthorized', text.unauthorized, { 'WWW-Authenticate': 'Bearer' })
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token?.startsWith(API_TOKEN_PREFIX) || token.length > 128) return unauthorized
  const tokenHash = hashToken(token)
  const limit = takeRequest(tokenHash)
  if (!limit.allowed) {
    // Refused before the token is looked up, so telemetry never sees it; the log is where rate limiting shows.
    logger.warn({ event: 'api_rate_limited' }, 'API token rate limited')
    return apiError('rate_limited', text.rateLimited, { 'Retry-After': String(limit.retryAfterSeconds) })
  }
  return (await (await app()).apiWorkspace(tokenHash)) ?? unauthorized
}

/** Answers an error the service threw as a plain-text Response in the API's error shape. */
async function apiProblem(error: unknown) {
  if (!(error instanceof Response)) {
    logger.error({ err: error, event: 'api_request_failed' }, 'API request failed')
    return apiError('internal', serverMessages().server.unknownError)
  }
  if (error.headers.get('content-type')?.startsWith('application/json')) return error
  return apiError(apiErrorCode(error.status), await error.text())
}

/**
 * A v1 route handler: authenticates the token, checks its scope, runs `handle`, and records the call by its route and
 * status. Every failure answers in the API's error shape. `endpoint` is the route as documented, never the requested path, so no ID reaches telemetry.
 */
export function apiRoute(endpoint: string, scope: ApiTokenScope, handle: ApiHandler) {
  return ({ request, params = {} }: { request: Request; params?: Record<string, string> }) =>
    withRequestContext(request, async () => {
      try {
        const context = await apiWorkspace(request)
        if (context instanceof Response) return context
        const response = apiScopeAllows(context.token.scope, scope)
          ? await handle(context, { request, params }).catch(apiProblem)
          : apiError('forbidden', serverMessages().server.api.readOnly)
        context.service.apiRequestCompleted(context.identity, endpoint, response.status)
        return response
      } catch (error) {
        return await apiProblem(error)
      }
    })
}
