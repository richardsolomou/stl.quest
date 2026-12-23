import { describe, expect, it, vi } from 'vitest'
import { logger } from './logger'
import {
  currentRequest,
  currentRequestId,
  currentRequestLogContext,
  setRequestIdentity,
  withRequestContext,
  withServerFunctionContext,
} from './requestContext'

describe('request context', () => {
  it('rejects oversized browser session identifiers in the actual request context', async () => {
    await withRequestContext(
      new Request('http://print.test/api/probe', {
        headers: { 'x-posthog-session-id': 'x'.repeat(129) },
      }),
      async () => {
        expect(currentRequestLogContext()?.sessionId).toBeUndefined()
        return Response.json({ ok: true })
      },
    )
  })

  it('preserves a caller request id and adds it to the response', async () => {
    const response = await withRequestContext(
      new Request('http://print.test/api/probe', { headers: { 'x-request-id': 'probe-id' } }),
      async () => Response.json({ requestId: currentRequestId() }),
    )
    expect(response.headers.get('x-request-id')).toBe('probe-id')
    await expect(response.json()).resolves.toEqual({ requestId: 'probe-id' })
  })

  it('generates an id and normalizes thrown responses', async () => {
    const response = await withRequestContext(new Request('http://print.test/api/probe'), async () => {
      throw new Response('missing', { status: 404 })
    })
    expect(response.status).toBe(404)
    expect(response.headers.get('x-request-id')).toBeTruthy()
  })

  it('logs unexpected request failures', async () => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    const failure = new Error('database unavailable')

    await withRequestContext(
      new Request('http://print.test/api/auth/sign-in/email', { headers: { 'x-request-id': 'auth-failure' } }),
      async () => Promise.reject(failure),
    )

    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure, event: 'http_request', outcome: 'error', status: 500 }),
      'request completed',
    )
    logged.mockRestore()
  })

  it('logs completed requests with structured context', async () => {
    const logged = vi.spyOn(logger, 'info').mockImplementation(() => logger)

    await withRequestContext(new Request('http://print.test/api/requests?secret=hidden', { method: 'POST' }), async () =>
      Response.json({ ok: true }, { status: 201 }),
    )

    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'http_request',
        method: 'POST',
        path: '/api/requests',
        status: 201,
        outcome: 'success',
        duration_ms: expect.any(Number),
      }),
      'request completed',
    )
    logged.mockRestore()
  })

  it('logs the path a route names in place of one that carries a credential', async () => {
    const logged = vi.spyOn(logger, 'info').mockImplementation(() => logger)

    await withRequestContext(
      new Request('http://print.test/api/slicer/claims/signature', { method: 'POST' }),
      async () => new Response('not found', { status: 404 }),
      '/api/slicer/…',
    )

    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/slicer/…' }), 'request completed')
    logged.mockRestore()
  })

  it('links logs to a verified person and browser session', async () => {
    const logged = vi.spyOn(logger, 'info').mockImplementation(() => logger)

    await withRequestContext(
      new Request('http://print.test/api/requests', {
        method: 'POST',
        headers: { 'x-posthog-distinct-id': 'person-id', 'x-posthog-session-id': 'session-id' },
      }),
      async () => {
        setRequestIdentity({
          id: 'person-id',
          email: 'person@test.invalid',
          name: 'Person',
          role: 'requester',
          workspaceId: 'workspace-id',
        })
        expect(currentRequestLogContext()).toEqual({
          request_id: expect.any(String),
          sessionId: 'session-id',
          posthogDistinctId: 'person-id',
          workspace_id: 'workspace-id',
        })
        return Response.json({ ok: true })
      },
    )

    expect(currentRequestLogContext()).toBeUndefined()
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })

  it('names the signed-in person whatever PostHog distinct id the client claims', async () => {
    await withRequestContext(
      new Request('http://print.test/api/probe', { headers: { 'x-posthog-distinct-id': 'spoofed-id' } }),
      async () => {
        expect(currentRequestLogContext()?.posthogDistinctId).toBeUndefined()
        setRequestIdentity({ id: 'person-id', email: 'person@test.invalid', name: 'Person', role: 'requester' })
        expect(currentRequestLogContext()?.posthogDistinctId).toBe('person-id')
        return Response.json({ ok: true })
      },
    )
  })

  it('gives a server function its own log context but no API request', async () => {
    const request = new Request('http://print.test/_serverFn/a', { method: 'POST', headers: { 'x-request-id': 'call' } })
    await withServerFunctionContext(request, async () => {
      expect(currentRequestLogContext()).toMatchObject({ request_id: 'call' })
      // Links in emails take their address from an API route's request, never from a server function's Host header.
      expect(currentRequest()).toBeUndefined()
    })
  })

  it('keeps an API route’s context for a server function it calls', async () => {
    const route = new Request('http://print.test/api/x', { headers: { 'x-request-id': 'route' } })
    const call = new Request('http://print.test/_serverFn/a', { headers: { 'x-request-id': 'call' } })
    await withRequestContext(route, async () => {
      await withServerFunctionContext(call, async () => expect(currentRequestId()).toBe('route'))
      return Response.json({ ok: true })
    })
  })

  it('does not log health checks', async () => {
    const logged = vi.spyOn(logger, 'debug').mockImplementation(() => logger)

    await withRequestContext(new Request('http://print.test/api/health'), async () => Response.json({ ok: true }))

    expect(logged).not.toHaveBeenCalled()
    logged.mockRestore()
  })

  it('does not log health checks under the base path', async () => {
    vi.stubEnv('BASE_PATH', '/stlquest')
    const logged = vi.spyOn(logger, 'debug').mockImplementation(() => logger)

    await withRequestContext(new Request('http://print.test/stlquest/api/health'), async () => Response.json({ ok: true }))

    expect(logged).not.toHaveBeenCalled()
    logged.mockRestore()
    vi.unstubAllEnvs()
  })
})
