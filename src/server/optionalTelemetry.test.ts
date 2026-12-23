import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { DrizzleQueryError } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BeforeSendFn } from 'posthog-node'
import { observeRpc, OptionalPostHogTelemetry, setActiveTelemetry, withServerSpan, withTelemetryContext } from './optionalTelemetry'
import { setRequestIdentity, withRequestContext, withServerFunctionContext } from './requestContext'
import type { TelemetryOptions } from './telemetry'

type Span = { name: string; attributes: Record<string, unknown>; status?: string }

const { capture, captureException, log, count, shutdown, construct, spans, thrownInSpan, createReal } = vi.hoisted(() => ({
  capture: vi.fn(),
  captureException: vi.fn(),
  log: vi.fn(),
  count: vi.fn(),
  shutdown: vi.fn(async () => undefined),
  construct: vi.fn(),
  spans: [] as Span[],
  thrownInSpan: [] as unknown[],
  createReal: vi.fn(),
}))

vi.mock('./telemetry', async (original) => ({
  ...(await original<typeof import('./telemetry')>()),
  createTelemetry: (env: Record<string, string | undefined>, options?: unknown) => {
    construct(env, options)
    const real: unknown = createReal(env, options)
    if (real) return real
    let open: ReturnType<typeof handle> | undefined
    const handle = (record: Span) => ({
      setAttribute: (key: string, value: unknown) => void (record.attributes[key] = value),
      setAttributes: (values: Record<string, unknown>) => void Object.assign(record.attributes, values),
      setStatus: (status: string) => void (record.status = status),
    })
    return {
      posthog: {
        capture,
        captureException,
        metrics: { count, histogram: vi.fn(), gauge: vi.fn() },
        withContext: (_context: unknown, work: () => unknown) => work(),
        getActiveSpan: () => open ?? null,
        withSpan: async (
          name: string,
          spanOptions: { attributes?: Record<string, unknown> },
          work: (span: ReturnType<typeof handle>) => unknown,
        ) => {
          const record: Span = { name, attributes: { ...spanOptions.attributes } }
          spans.push(record)
          open = handle(record)
          try {
            return await work(open)
          } catch (error) {
            thrownInSpan.push(error)
            throw error
          }
        },
      },
      log,
      shutdown,
    }
  },
}))

const identity = { id: 'person', email: 'ada@person.test', name: 'Ada', role: 'requester' as const, workspaceId: 'workspace' }
const request = () => new Request('https://stl.quest/action', { method: 'POST', headers: { 'x-posthog-session-id': 'session' } })
const signedIn = <T>(work: () => Promise<T>) =>
  withServerFunctionContext(request(), async () => {
    setRequestIdentity(identity)
    return await work()
  })

beforeEach(() => {
  vi.clearAllMocks()
  spans.length = 0
  thrownInSpan.length = 0
  vi.stubEnv('VITE_POSTHOG_PROJECT_TOKEN', 'test-token')
})
afterEach(() => setActiveTelemetry(undefined))

describe('OptionalPostHogTelemetry', () => {
  it('names the release and the deployment type on logs, spans, and metrics', () => {
    expect(new OptionalPostHogTelemetry(() => true, { deployment_type: 'hosted' })).toBeInstanceOf(OptionalPostHogTelemetry)
    expect(construct).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serviceVersion: expect.any(String), resourceAttributes: { deployment_type: 'hosted' } }),
    )
  })

  it('activates server function telemetry only while an application owns it', async () => {
    await expect(observeRpc(request(), async () => 'before')).resolves.toBe('before')
    setActiveTelemetry(new OptionalPostHogTelemetry(() => true))
    await expect(observeRpc(request(), async () => 'active')).resolves.toBe('active')
    setActiveTelemetry(undefined)
    await expect(observeRpc(request(), async () => 'after')).resolves.toBe('after')

    expect(spans.map(({ name }) => name)).toEqual(['server_function'])
  })

  it('names the signed-in person on a server function’s span', async () => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    await withServerFunctionContext(request(), () => telemetry.rpcObserver(request(), async () => setRequestIdentity(identity)))
    expect(spans[0].attributes).toMatchObject({ posthogDistinctId: 'person', workspace_id: 'workspace', sessionId: 'session' })
  })

  it('keeps a server function’s error message off its span and passes the error on', async () => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    const failure = new Error('550 <ada@person.test> unknown', { cause: new Response('refused', { status: 502 }) })
    await expect(telemetry.rpcObserver(request(), () => Promise.reject(failure))).rejects.toBe(failure)
    expect(thrownInSpan).toHaveLength(1)
    expect([String(thrownInSpan[0]), (thrownInSpan[0] as Error).stack]).toEqual(['Error: Error', 'Error'])
    expect(spans[0].attributes).toMatchObject({ 'http.response.status_code': 502, 'server.function.outcome': 'error' })
  })

  it('names the person an API route found on the span around it', async () => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    setActiveTelemetry(telemetry)
    await telemetry.span('http_request', () =>
      withRequestContext(request(), async () => {
        setRequestIdentity(identity)
        return new Response('ok')
      }),
    )
    expect(spans[0].attributes).toMatchObject({ posthogDistinctId: 'person', workspace_id: 'workspace' })
  })

  it('adds the application context to product events and shuts down', async () => {
    const telemetry = new OptionalPostHogTelemetry(() => true, { app_version: '1.2.3', deployment_type: 'hosted' })
    telemetry.capture('person', 'request_created', { count: 2 })
    await telemetry.shutdown()
    expect(capture).toHaveBeenCalledWith({
      distinctId: 'person',
      event: 'request_created',
      properties: { count: 2, app_version: '1.2.3', deployment_type: 'hosted' },
    })
    expect(shutdown).toHaveBeenCalledOnce()
  })

  it('adds the request’s workspace to events', async () => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    await signedIn(async () => telemetry.capture('person', 'invite_created', { role: 'admin' }))
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ properties: { workspace_id: 'workspace', role: 'admin' } }))
  })

  it('adds workspace context to events and exceptions', () => {
    const workspaceTelemetry = withTelemetryContext(new OptionalPostHogTelemetry(() => true), { workspace_id: 'anonymous-workspace' })
    const failure = new Error('unavailable')

    workspaceTelemetry.capture('person', 'request_created', { print_type: 'resin' })
    workspaceTelemetry.exception(failure, { action: 'create_request' })

    expect(capture).toHaveBeenCalledWith({
      distinctId: 'person',
      event: 'request_created',
      properties: { print_type: 'resin', workspace_id: 'anonymous-workspace' },
    })
    expect(captureException).toHaveBeenCalledWith(failure, {
      properties: { action: 'create_request', workspace_id: 'anonymous-workspace' },
    })
  })

  it('correlates exceptions with the request’s person, session, and workspace', async () => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    const failure = new Error('database unavailable')
    await signedIn(async () => telemetry.exception(failure, { action: 'save' }))
    expect(captureException).toHaveBeenCalledWith(failure, {
      distinctId: 'person',
      properties: { action: 'save', workspace_id: 'workspace', request_id: expect.any(String), $session_id: 'session' },
    })
  })

  it('captures a failed query without its values', () => {
    new OptionalPostHogTelemetry(() => true).exception(new DrizzleQueryError('select $1', ['ada@person.test'], new Error('refused')))
    expect((captureException.mock.calls[0][0] as Error).message).toBe('Failed query: select $1')
  })

  it('maps structured Pino records to PostHog logs', () => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    telemetry.log({ level: 50, time: 1_234, msg: 'request failed', request_id: 'request-id', err: { type: 'Error' } })
    expect(log).toHaveBeenCalledWith('error', 'request failed', { request_id: 'request-id', err: { type: 'Error' } })
  })
})

describe('the telemetry setting', () => {
  const sent = (telemetry: OptionalPostHogTelemetry) => telemetry.capture('person', 'request_created')

  it('is checked for every event', () => {
    let enabled = true
    const telemetry = new OptionalPostHogTelemetry(() => enabled)
    sent(telemetry)
    enabled = false
    sent(telemetry)
    enabled = true
    sent(telemetry)
    expect(capture).toHaveBeenCalledTimes(2)
  })

  it('creates no PostHog client while off', () => {
    sent(new OptionalPostHogTelemetry(() => false))
    expect(construct).not.toHaveBeenCalled()
  })

  it('sends what was recorded while on as it turns off, then nothing, nor the span it was turned off in', async () => {
    const received: string[] = []
    const server = http.createServer((incoming, response) => {
      received.push(incoming.url ?? '')
      response.setHeader('content-type', 'application/json')
      response.end('{"results":{}}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('VITE_POSTHOG_HOST', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    const real = await vi.importActual<typeof import('./telemetry')>('./telemetry')
    createReal.mockImplementationOnce(real.createTelemetry)
    let enabled = true
    const telemetry = new OptionalPostHogTelemetry(() => enabled)
    telemetry.count('recorded.while_on')
    await telemetry.span('http_request', async () => {
      enabled = false
      await telemetry.settingChanged()
    })
    await vi.waitFor(() => expect(received).toEqual(['/i/v1/metrics?token=test-token']))
    received.length = 0
    telemetry.capture('person', 'request_created')
    telemetry.count('storage.operations')
    await telemetry.span('storage.read', async () => 'read')
    await telemetry.shutdown()
    server.close()

    expect(received).toEqual([])
  })

  it('starts sending once turned on without a restart', () => {
    let enabled = false
    const telemetry = new OptionalPostHogTelemetry(() => enabled)
    enabled = true
    sent(telemetry)
    expect(capture).toHaveBeenCalledOnce()
  })
})

describe('the last check before an event is sent', () => {
  const beforeSend = (enabled: () => boolean) => {
    expect(new OptionalPostHogTelemetry(enabled, { app_version: '1.2.3', deployment_type: 'hosted' })).toBeDefined()
    return (construct.mock.calls[0][1] as TelemetryOptions).beforeSend!
  }
  const event = (properties: Record<string, unknown>) =>
    ({ distinctId: 'person', event: '$exception', properties }) as unknown as Parameters<BeforeSendFn>[0]

  it('drops what exception autocapture sends after telemetry is turned off', () => {
    let enabled = true
    const check = beforeSend(() => enabled)
    enabled = false
    expect(check(event({}))).toBeNull()
  })

  it('describes the application on an uncaught exception', () => {
    expect(beforeSend(() => true)(event({}))?.properties).toEqual({ app_version: '1.2.3', deployment_type: 'hosted' })
  })

  it('cuts an uncaught failed query’s values and the stack that repeats them', () => {
    const value = 'Failed query: select $1\nparams: ada@person.test'
    const checked = beforeSend(() => true)(event({ $exception_list: [{ type: 'Error', value, stacktrace: { frames: [] } }] }))
    expect(checked?.properties?.$exception_list).toEqual([{ type: 'Error', value: 'Failed query: select $1' }])
  })

  it('masks an email address and keeps the stack', () => {
    const stacktrace = { frames: [] }
    const list = [{ type: 'Error', value: '550 <ada@person.test> unknown', stacktrace }]
    expect(beforeSend(() => true)(event({ $exception_list: list }))?.properties?.$exception_list).toEqual([
      { type: 'Error', value: '550 <[email]> unknown', stacktrace },
    ])
  })
})

describe('withServerSpan', () => {
  it('runs work plainly while no application is active', async () => {
    await expect(withServerSpan('storage.read', async () => 'read')).resolves.toBe('read')
    expect(spans).toEqual([])
  })

  it('carries the request’s person and workspace', async () => {
    setActiveTelemetry(new OptionalPostHogTelemetry(() => true))
    await signedIn(() => withServerSpan('storage.read', async () => 'read', { attributes: { adapter: 's3' } }))
    expect(spans[0].attributes).toMatchObject({ adapter: 's3', outcome: 'success', posthogDistinctId: 'person', workspace_id: 'workspace' })
  })

  it('rethrows a failure and records its class but not its message', async () => {
    setActiveTelemetry(new OptionalPostHogTelemetry(() => true))
    const failure = new TypeError('cannot open /prints/ada/dragon.stl')
    await expect(withServerSpan('storage.read', () => Promise.reject(failure))).rejects.toBe(failure)
    expect(spans[0]).toEqual({ name: 'storage.read', attributes: { outcome: 'error', 'error.type': 'TypeError' }, status: 'error' })
  })

  it('fails the span of work that answers a failure instead of throwing it', async () => {
    setActiveTelemetry(new OptionalPostHogTelemetry(() => true))
    await withServerSpan('http_request', async () => 500, {
      result: (status) => ({ outcome: 'error', attributes: { 'http.response.status_code': status } }),
    })
    expect(spans[0]).toEqual({
      name: 'http_request',
      attributes: { outcome: 'error', 'http.response.status_code': 500 },
      status: 'error',
    })
  })

  it('leaves the span unfailed by an expected failure', async () => {
    setActiveTelemetry(new OptionalPostHogTelemetry(() => true))
    const failure = () => ({ outcome: 'missing', expected: true })
    await withServerSpan('storage.read', () => Promise.reject(new Error('gone')), { failure }).catch(() => undefined)
    expect([spans[0].attributes.outcome, spans[0].status]).toEqual(['missing', undefined])
  })
})
