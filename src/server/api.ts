import type { z } from 'zod'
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
type ApiInput = { request: Request; params: Record<string, string> }
type ApiHandler = (context: ApiContext, input: ApiInput) => Promise<Response>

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

/** `value` checked against `schema`, or a thrown 400 that names the first field it got wrong. */
export function apiParse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const detail = issue ? `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}` : 'malformed'
  throw new Response(serverMessages().server.api.invalidBody(detail), { status: 400 })
}

/** The kind of body a call sends, from its Content-Type; anything but JSON and multipart is refused with 415. */
export function apiBodyKind(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type === 'application/json') return 'json'
  if (type === 'multipart/form-data') return 'multipart'
  throw new Response(serverMessages().server.api.unsupportedMediaType, { status: 415 })
}

/** A JSON body checked against `schema`; any other kind of body is refused with 415. */
export async function apiJson<Schema extends z.ZodType>(request: Request, schema: Schema) {
  if (apiBodyKind(request) !== 'json') throw new Response(serverMessages().server.api.unsupportedMediaType, { status: 415 })
  const body = await request.json().catch(() => {
    throw new Response(serverMessages().server.api.invalidBody('the body is not JSON'), { status: 400 })
  })
  return apiParse(schema, body)
}

/** Room for a multipart body's other parts and boundaries next to its model. */
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024

/**
 * A multipart body with a model in its `file` part and JSON in its `field` part, checked against `schema`. The body is
 * counted as it arrives, so one over `maxModelBytes` is refused with 413 before it is all held in memory.
 */
export async function apiModelUpload<Schema extends z.ZodType>(request: Request, field: string, schema: Schema, maxModelBytes: number) {
  const text = serverMessages().server.api
  const tooLarge = () => new Response(text.modelTooLarge(maxModelBytes / 1024 / 1024), { status: 413 })
  const maxBytes = maxModelBytes + MULTIPART_OVERHEAD_BYTES
  if (Number(request.headers.get('content-length')) > maxBytes) throw tooLarge()
  // Read by hand rather than piped, so a body over the limit is cancelled at its source instead of left erroring.
  const chunks: Uint8Array[] = []
  let received = 0
  const reader = request.body?.getReader()
  for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader!.read()) {
    received += chunk.value.byteLength
    if (received > maxBytes) {
      await reader!.cancel()
      throw tooLarge()
    }
    chunks.push(chunk.value)
  }
  const form = await new Response(new Blob(chunks as BlobPart[]), {
    headers: { 'content-type': request.headers.get('content-type') ?? '' },
  })
    .formData()
    .catch(() => {
      throw new Response(text.invalidBody('the multipart body is malformed'), { status: 400 })
    })
  const file = form.get('file')
  if (!(file instanceof File) || !file.size)
    throw new Response(text.invalidBody('file: send the model in a part named file'), { status: 400 })
  if (file.size > maxModelBytes) throw tooLarge()
  const fields = form.get(field)
  if (typeof fields !== 'string' && !(fields instanceof File))
    throw new Response(text.invalidBody(`${field}: send the fields as JSON in a part named ${field}`), { status: 400 })
  let parsed: unknown
  try {
    parsed = JSON.parse(typeof fields === 'string' ? fields : await fields.text())
  } catch {
    throw new Response(text.invalidBody(`${field}: the part is not JSON`), { status: 400 })
  }
  return { file, fields: apiParse(schema, parsed) }
}
