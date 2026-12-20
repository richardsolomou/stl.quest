import busboy, { type Busboy } from 'busboy'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import type { z } from 'zod'
import { holdFolderRoom, NOT_ENOUGH_SPACE } from '../adapters/filesystemCapacity'
import { apiScopeAllows, apiTokenPrefix, hasApiTokenPrefix, type ApiTokenScope } from '../core/apiTokens'
import { API_ERROR_CODES, apiErrorCode, type ApiErrorCode } from '../core/api'
import { app, hashToken } from './app'
import { serverMessages } from './locale'
import { logger } from './logger'
import { readLimitedBody } from './readLimitedBody'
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
  if (!token || !hasApiTokenPrefix(token) || token.length > 128) return unauthorized
  const tokenHash = hashToken(token)
  const limit = takeRequest(tokenHash)
  if (!limit.allowed) {
    // Refused before the token is looked up, so telemetry never sees it; the log is where rate limiting shows.
    logger.warn({ event: 'api_rate_limited' }, 'API token rate limited')
    return apiError('rate_limited', text.rateLimited, { 'Retry-After': String(limit.retryAfterSeconds) })
  }
  const context = await (await app()).apiWorkspace(tokenHash)
  // A token's prefix names its kind, so a slicer worker's token is never taken for another and the reverse.
  return context && token.startsWith(apiTokenPrefix(context.token.scope)) ? context : unauthorized
}

/** Answers an error the service threw as a plain-text Response in the API's error shape. */
export async function apiProblem(error: unknown) {
  if (!(error instanceof Response)) {
    logger.error({ err: error, event: 'api_request_failed' }, 'API request failed')
    return apiError('internal', serverMessages().server.unknownError)
  }
  return apiError(apiErrorCode(error.status), await error.text())
}

/**
 * A v1 route handler: authenticates the token, checks its scope, runs `handle`, and records the call by its route and
 * status. Every failure answers in the API's error shape. `endpoint` is the route as documented, never the requested path, so no ID reaches telemetry.
 * `recorded` leaves out calls not worth an event, such as a worker's poll that found nothing to do.
 */
export function apiRoute(endpoint: string, scope: ApiTokenScope, handle: ApiHandler, recorded: (status: number) => boolean = () => true) {
  return ({ request, params = {} }: { request: Request; params?: Record<string, string> }) =>
    withRequestContext(request, async () => {
      try {
        const context = await apiWorkspace(request)
        if (context instanceof Response) return context
        const response = apiScopeAllows(context.token.scope, scope)
          ? await handle(context, { request, params }).catch(apiProblem)
          : apiError('forbidden', scopeRefusal(context.token.scope, scope))
        if (recorded(response.status)) context.service.apiRequestCompleted(context.identity, endpoint, response.status)
        return response
      } catch (error) {
        return await apiProblem(error)
      }
    })
}

/** Why a token of `scope` may not call an endpoint that needs `needed`. */
function scopeRefusal(scope: ApiTokenScope, needed: ApiTokenScope) {
  const text = serverMessages().server.api
  if (scope === 'estimate') return text.estimateOnly
  return needed === 'estimate' ? text.notEstimateToken : text.readOnly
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

/** Room for a multipart body's other parts and boundaries next to its model. */
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024
/** A JSON body, and the JSON part of a multipart one, hold a few fields; anything larger is not one. */
const MAX_JSON_BYTES = 64 * 1024
/** How long a body may go without a byte arriving before it is refused, so a stalled sender frees its upload slot. */
export const API_BODY_IDLE_MS = 30_000
/**
 * How long a whole model body may take to arrive, however steadily it comes, so a slow sender frees its upload slot
 * and its room in the temp folder. Under Node's own 5-minute limit for receiving a request, so the API answers first
 * and in its own error shape. Fixed rather than scaled to the declared length: a body sent without one holds the most
 * room, and a longer allowance for a larger body would hold more room for longer.
 */
export const API_BODY_TOTAL_MS = 4 * 60_000

/** A JSON body checked against `schema`; any other kind of body is refused with 415, and one over 64 KB with 413. */
export async function apiJson<Schema extends z.ZodType>(request: Request, schema: Schema) {
  const text = serverMessages().server.api
  if (apiBodyKind(request) !== 'json') throw new Response(text.unsupportedMediaType, { status: 415 })
  const bytes = await readLimitedBody(request, MAX_JSON_BYTES)
  if (!bytes) throw new Response(text.invalidBody('the body is over 64 KB'), { status: 413 })
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new Response(text.invalidBody('the body is not JSON'), { status: 400 })
  }
  return apiParse(schema, body)
}

/** A model received from an API call: kept in a temporary file, and read from disk only when it is asked for. */
export type ApiModelFile = { name: string; size: number; blob: Blob }

/**
 * Receives a multipart body with a model in its `file` part and JSON in its `field` part, checked against `schema`,
 * and runs `work` with them. The model streams to a temporary file as it arrives, so memory only ever holds the small
 * JSON part; the file is removed once `work` settles. A model over `maxModelBytes` is refused with 413 as soon as it
 * passes the limit, a body the temp folder has no room for with 507 before any of it is read, and a body that stops
 * arriving for `API_BODY_IDLE_MS`, or is still arriving after `API_BODY_TOTAL_MS`, with 400.
 */
export async function withApiModelUpload<Schema extends z.ZodType, T>(
  request: Request,
  field: string,
  schema: Schema,
  maxModelBytes: number,
  work: (upload: { file: ApiModelFile; fields: z.output<Schema> }) => Promise<T>,
): Promise<T> {
  const text = serverMessages().server.api
  const room = await holdTemporaryRoom(request, maxModelBytes)
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-api-model-')).catch((error: unknown) => {
    room.release()
    throw error
  })
  try {
    const received = await receiveMultipart(request, field, maxModelBytes, path.join(directory, 'model'), room.landed)
    const blob = received.file && (await fs.openAsBlob(received.file.path))
    if (!received.file || !blob?.size) throw new Response(text.invalidBody('file: send the model in a part named file'), { status: 400 })
    if (received.fields === undefined)
      throw new Response(text.invalidBody(`${field}: send the fields as JSON in a part named ${field}`), { status: 400 })
    let parsed: unknown
    try {
      parsed = JSON.parse(received.fields)
    } catch {
      throw new Response(text.invalidBody(`${field}: the part is not JSON`), { status: 400 })
    }
    const fields = apiParse(schema, parsed)
    return await work({ file: { name: received.file.name, size: blob.size, blob }, fields })
  } finally {
    room.release()
    await fs.promises.rm(directory, { recursive: true, force: true })
  }
}

/**
 * Holds room in the temp folder for the body before any of it is read: as much as it declares, or, when it declares
 * nothing, what room there is up to the most a model may be. A body over the limit is refused with 413, one there is
 * no room for with 507, and one that outgrows the room it holds with 507 as it streams.
 */
async function holdTemporaryRoom(request: Request, maxModelBytes: number) {
  const mostBytes = maxModelBytes + MULTIPART_OVERHEAD_BYTES
  const declared = Number(request.headers.get('content-length') || Number.NaN)
  try {
    if (declared > mostBytes) throw modelTooLarge(maxModelBytes)
    return await holdFolderRoom(os.tmpdir(), Number.isSafeInteger(declared) && declared >= 0 ? declared : undefined, mostBytes)
  } catch (error) {
    await request.body?.cancel()
    throw error
  }
}

const modelTooLarge = (maxModelBytes: number) =>
  new Response(serverMessages().server.api.modelTooLarge(maxModelBytes / 1024 / 1024), { status: 413 })

/**
 * Streams a multipart body: its `file` part to `target`, its `field` part into memory, and every other part away.
 * `received` hears of each chunk of the body as it arrives, and refuses the body with 507 by answering false.
 */
async function receiveMultipart(
  request: Request,
  field: string,
  maxModelBytes: number,
  target: string,
  received: (bytes: number) => boolean,
) {
  const text = serverMessages().server.api
  const tooLarge = () => modelTooLarge(maxModelBytes)
  const invalid = (detail: string) => new Response(text.invalidBody(detail), { status: 400 })
  if (!request.body) throw invalid('file: send the model in a part named file')
  let parser: Busboy
  try {
    parser = busboy({
      headers: { 'content-type': request.headers.get('content-type') ?? '' },
      // Busboy stops a file when it reaches `fileSize`, so a model of exactly the limit needs one byte more.
      limits: { fileSize: maxModelBytes + 1, fieldSize: MAX_JSON_BYTES, files: 4, fields: 4, parts: 8 },
    })
  } catch {
    await request.body.cancel()
    throw invalid('the multipart body is malformed')
  }
  const source = Readable.fromWeb(request.body as import('node:stream/web').ReadableStream)
  const result: { file?: { name: string; path: string }; fields?: string } = {}
  const writes: Promise<unknown>[] = []
  return await new Promise<typeof result>((resolve, reject) => {
    let settled = false
    let idle: ReturnType<typeof setTimeout> | undefined
    const deadline = setTimeout(
      () => finish(invalid(`the body took longer than ${API_BODY_TOTAL_MS / 60_000} minutes to arrive`)),
      API_BODY_TOTAL_MS,
    )
    const finish = (failure?: Response) => {
      if (settled) return
      settled = true
      clearTimeout(idle)
      clearTimeout(deadline)
      if (!failure) return resolve(result)
      source.destroy()
      parser.destroy()
      reject(failure)
    }
    const stillArriving = () => {
      clearTimeout(idle)
      idle = setTimeout(() => finish(invalid('the body stopped arriving')), API_BODY_IDLE_MS)
    }
    stillArriving()
    source.on('data', (chunk: Buffer) => {
      if (!received(chunk.length)) return finish(new Response(NOT_ENOUGH_SPACE, { status: 507 }))
      stillArriving()
    })
    source.on('error', () => finish(invalid('the body could not be read')))
    parser.on('error', () => finish(invalid('the multipart body is malformed')))
    parser.on('partsLimit', () => finish(invalid('the multipart body has too many parts')))
    parser.on('field', (name, value, info) => {
      if (name !== field || result.fields !== undefined) return
      if (info.valueTruncated) finish(invalid(`${field}: the part is over 64 KB`))
      else result.fields = value
    })
    parser.on('file', (name, stream, info) => {
      if (name === 'file' && !result.file) {
        result.file = { name: info.filename ?? '', path: target }
        stream.on('limit', () => finish(tooLarge()))
        writes.push(pipeline(stream, fs.createWriteStream(target)))
      } else if (name === field && result.fields === undefined) {
        // Sent as a file part, such as curl's `-F field=@fields.json`.
        const chunks: Buffer[] = []
        let size = 0
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_JSON_BYTES) finish(invalid(`${field}: the part is over 64 KB`))
          else chunks.push(chunk)
        })
        writes.push(finished(stream).then(() => (result.fields ??= Buffer.concat(chunks).toString('utf8'))))
      } else stream.resume()
    })
    parser.on('close', () => {
      Promise.all(writes).then(
        () => finish(),
        () => finish(invalid('the body could not be read')),
      )
    })
    source.pipe(parser)
  })
}
