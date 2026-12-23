import { createRootRoute, createRoute } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from './logger'
import { OptionalPostHogTelemetry, setActiveTelemetry } from './optionalTelemetry'
import { observeRequest, recordRequest, routePatterns } from './requestTiming'

// The application's own tree imports every page, which takes seconds.
vi.mock('../routeTree.gen', () => {
  const root = createRootRoute()
  const paths = ['/track/$token', '/api/files/$requestId', '/api/health', '/t/$']
  return { routeTree: root.addChildren(paths.map((path) => createRoute({ getParentRoute: () => root, path }))) }
})

const patterns = routePatterns((await import('../routeTree.gen')).routeTree)

afterEach(() => {
  setActiveTelemetry(undefined)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('routePatterns', () => {
  it('names a request by its route, never the token in its path', () => {
    expect(patterns('/track/secret-token')).toBe('/track/$token')
  })

  it('finds the route under a base path', () => {
    vi.stubEnv('BASE_PATH', '/prints')
    expect(patterns('/prints/track/secret-token')).toBe('/track/$token')
  })

  it('names an address no route serves as unmatched', () => {
    expect(patterns('/wp-admin/setup.php')).toBe('unmatched')
  })
})

describe('recordRequest', () => {
  const recorded = (record: Partial<Parameters<typeof recordRequest>[1]>) => {
    const telemetry = { count: vi.fn(), duration: vi.fn() }
    const warned = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    recordRequest(telemetry, { method: 'GET', route: '/plan', status: 200, durationMs: 40, ...record })
    return { ...telemetry, warned }
  }

  it('counts and times a request by its route and answer', () => {
    const attributes = { method: 'GET', route: '/plan', outcome: 'refused', status_class: '4xx' }
    const { count, duration, warned } = recorded({ status: 404 })
    expect([count.mock.calls, duration.mock.calls]).toEqual([
      [['http_server.requests', attributes]],
      [['http_server.duration', 40, attributes]],
    ])
    expect(warned).not.toHaveBeenCalled()
  })

  it.each([
    [{ status: 500 }, 'page_failed'],
    [{ durationMs: 12_000 }, 'page_slow'],
  ])('logs a page that answered with %o', (record, event) => {
    expect(recorded(record).warned).toHaveBeenCalledWith(expect.objectContaining({ event, route: '/plan' }), expect.any(String))
  })

  it('leaves a failed API route to its own log', () => {
    expect(recorded({ route: '/api/v1/printers', status: 500 }).warned).not.toHaveBeenCalled()
  })

  it('names an unusual method as other', () => {
    expect(recorded({ method: 'PROPFIND' }).count).toHaveBeenCalledWith(
      'http_server.requests',
      expect.objectContaining({ method: 'other' }),
    )
  })
})

describe('observeRequest', () => {
  const observed = async (pathname: string) => {
    const telemetry = new OptionalPostHogTelemetry(() => true)
    setActiveTelemetry(telemetry)
    const span = vi.spyOn(telemetry, 'span')
    const count = vi.spyOn(telemetry, 'count')
    const handle = async () => ({ response: new Response('ok') })
    await observeRequest(new Request(`http://print.test${pathname}`), pathname, handle)
    return { span, count }
  }

  it('traces an API route by its pattern', async () => {
    const { span, count } = await observed('/api/files/private-id')
    expect(span).toHaveBeenCalledWith('http_request', expect.any(Function), {
      attributes: { 'http.request.method': 'GET', 'http.route': '/api/files/$requestId' },
    })
    expect(count).toHaveBeenCalledOnce()
  })

  it.each(['/t/e/', '/api/health'])('does not measure %s', async (pathname) => {
    const { span, count } = await observed(pathname)
    expect([span.mock.calls, count.mock.calls]).toEqual([[], []])
  })
})
