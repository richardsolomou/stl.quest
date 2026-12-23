import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Identity } from '../core/types'
import { withRequestLocale } from './locale'
import { logger } from './logger'
import { describeActiveSpan } from './optionalTelemetry'
import { requestContext as postHogRequestContext } from './telemetry'
import { appPath } from '../basePath'

type LogContext = {
  request_id: string
  sessionId?: string
  posthogDistinctId?: string
  workspace_id?: string
}

type RequestContext = { request: Request; log: LogContext; serverFunction?: boolean }

const storage = new AsyncLocalStorage<RequestContext>()

/**
 * Runs shared work a request happens to start, such as opening its workspace, without that request's person or ID, which
 * everything the work leaves running would keep.
 */
export const withoutRequestContext = <T>(work: () => T): T => storage.exit(work)

export function currentRequestId() {
  return storage.getStore()?.log.request_id
}

/** The API route's request; undefined in a server function, whose context exists for logs and telemetry only. */
export function currentRequest() {
  const store = storage.getStore()
  return store?.serverFunction ? undefined : store?.request
}

export function currentRequestLogContext() {
  return storage.getStore()?.log
}

export function setRequestIdentity(identity: Identity) {
  const store = storage.getStore()
  if (!store) return
  // The server's own sign-in check names the person, so a request without the browser's headers, such as an API call, has one too.
  store.log.posthogDistinctId = identity.id
  if (identity.workspaceId) store.log.workspace_id = identity.workspaceId
}

const requestIdOf = (request: Request) => request.headers.get('x-request-id')?.slice(0, 128) || crypto.randomUUID()

/** Runs a server function's work with the context its logs, exceptions, and spans carry; a call from an API route keeps the route's. */
export function withServerFunctionContext<T>(request: Request | undefined, work: () => Promise<T>): Promise<T> {
  if (!request || storage.getStore()) return work()
  const { sessionId } = postHogRequestContext(request)
  return storage.run({ request, log: { request_id: requestIdOf(request), sessionId }, serverFunction: true }, work)
}

/** `loggedPath` replaces the request's path in logs when the path itself carries a credential, such as a signed link. */
export async function withRequestContext(request: Request, handler: () => Promise<Response>, loggedPath?: string) {
  const requestId = requestIdOf(request)
  const { sessionId } = postHogRequestContext(request)
  const startedAt = performance.now()
  const path = new URL(request.url).pathname
  return withRequestLocale(request, () =>
    storage.run({ request, log: { request_id: requestId, sessionId } }, async () => {
      let response: Response
      let unexpectedError: unknown
      try {
        response = await handler()
      } catch (error) {
        if (error instanceof Response) response = error
        else {
          unexpectedError = error
          response = Response.json({ error: 'internal server error' }, { status: 500 })
        }
      }
      describeActiveSpan()
      const headers = new Headers(response.headers)
      headers.set('x-request-id', requestId)
      if (path !== appPath('/api/health')) {
        const context = {
          event: 'http_request',
          outcome: response.status >= 500 ? 'error' : response.status >= 400 ? 'rejected' : 'success',
          method: request.method,
          path: loggedPath ?? path,
          status: response.status,
          duration_ms: Math.round(performance.now() - startedAt),
        }
        if (response.status >= 500)
          logger.error({ ...context, ...(unexpectedError === undefined ? {} : { err: unexpectedError }) }, 'request completed')
        else if (request.method !== 'GET' || context.duration_ms >= 1_000) logger.info(context, 'request completed')
        else logger.debug(context, 'request completed')
      }
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
    }),
  )
}
