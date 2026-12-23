import { createCsrfMiddleware, createMiddleware } from '@tanstack/react-start'
import { messagesFor } from '../core/i18n'
import { captchaSources, contentSecurityPolicy } from './contentSecurityPolicy'
import { acceptedOrigins } from './origins'
import { withServerFunction } from './serverFunction'

const policy = (sources: Record<string, string[]>) =>
  Object.entries(sources)
    .map(([directive, values]) => [directive, ...values].join(' '))
    .join('; ')

const securityHeaders: Record<string, string> = {
  'content-security-policy': policy(contentSecurityPolicy),
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
}

/**
 * The headers for a public request form's page: the same policy with its captcha's sources added, and, when its workspace
 * lists sites that may frame it, `frame-ancestors` opened to them and no `X-Frame-Options`, which cannot name origins and
 * which browsers ignore once `frame-ancestors` is set.
 */
export function formPageSecurityHeaders(frameAncestors?: string[]): Record<string, string> {
  const sources = {
    ...contentSecurityPolicy,
    'script-src': [...(contentSecurityPolicy['script-src'] ?? []), ...captchaSources],
    'frame-src': ["'self'", ...captchaSources],
  }
  if (!frameAncestors) return { ...securityHeaders, 'content-security-policy': policy(sources) }
  const { 'x-frame-options': _refused, ...headers } = securityHeaders
  return { ...headers, 'content-security-policy': policy({ ...sources, 'frame-ancestors': frameAncestors }) }
}

function addSecurityHeaders(headers: Headers, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) if (!headers.has(name)) headers.set(name, value)
}

/** Times page renders and API routes for telemetry; server functions time themselves in `rpc`. */
export const requestTiming = createMiddleware({ type: 'request' }).server(async ({ request, pathname, handlerType, next }) => {
  if (handlerType !== 'router') return next()
  const { observeRequest } = await import('./requestTiming')
  return await observeRequest(request, pathname, async () => await next())
})

/** Adds `securityHeaders` to every response Start renders, keeping any a route set itself. */
export const securityHeadersMiddleware = createMiddleware({ type: 'request' }).server(async ({ request, pathname, handlerType, next }) => {
  const result = await next()
  // Only a public request form's page may load its captcha, and be framed, by the sites its workspace lists.
  const formPage =
    handlerType === 'router' && request.method === 'GET'
      ? await import('./embedFraming').then(async ({ isFormPage, formFrameAncestors }) =>
          isFormPage(pathname) ? { ancestors: await formFrameAncestors(pathname) } : undefined,
        )
      : undefined
  const values = formPage ? formPageSecurityHeaders(formPage.ancestors) : securityHeaders
  try {
    addSecurityHeaders(result.response.headers, values)
    return result
  } catch {
    // `Response.redirect()` and `fetch()` responses have immutable headers, so those are copied first.
    const response = new Response(result.response.body, result.response)
    addSecurityHeaders(response.headers, values)
    return response
  }
})

/** TanStack's server function CSRF check, accepting the same origins as `requireSameOrigin` when a browser omits `Sec-Fetch-Site`. */
export const csrf = createCsrfMiddleware({
  filter: ({ handlerType }) => handlerType === 'serverFn',
  origin: (origin, { request }) => acceptedOrigins(request).includes(origin),
})

/**
 * A tab opened before a deploy can call a server function the deploy removed. TanStack answers with a JSON 500 that its
 * client returns as a successful result, so this replaces it with a plain-text 404 the client throws with this message.
 */
export const staleServerFunctions = createMiddleware({ type: 'request' }).server(async ({ handlerType, next }) => {
  if (handlerType !== 'serverFn') return next()
  try {
    return await next()
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith('Server function info not found for '))) throw error
    // Sent in English; the browser translates it by matching the English text.
    return new Response(messagesFor('en').shell.query.staleServerFunction, {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
})

/** Names each server function for logs and telemetry recorded while it runs. */
export const serverFunctionIdentity = createMiddleware({ type: 'function' }).server(({ serverFnMeta, next }) =>
  withServerFunction({ name: serverFnMeta.name, filename: serverFnMeta.filename }, next),
)
