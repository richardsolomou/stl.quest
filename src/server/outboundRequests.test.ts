import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { observeOutboundRequests, outboundProvider } from './outboundRequests'

const telemetry = { count: vi.fn(), duration: vi.fn() }
let server: http.Server
let stop: () => void
let origin: string

beforeEach(async () => {
  vi.clearAllMocks()
  server = http.createServer((request, response) => {
    if (request.url === '/broken') return void request.socket.destroy()
    response.statusCode = 503
    response.end('busy')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  stop = observeOutboundRequests(telemetry, new Set())
})
afterEach(() => {
  stop()
  server.closeAllConnections()
  server.close()
})

it('counts and times an answered request without naming the host', async () => {
  await (await fetch(`${origin}/private/path`)).text()
  expect(telemetry.count.mock.calls).toEqual([['external_request.requests', { provider: 'local', outcome: 'error', status_class: '5xx' }]])
  expect(telemetry.duration).toHaveBeenCalledWith('external_request.duration', expect.any(Number), { provider: 'local' })
})

it('counts a request that got no answer', async () => {
  await expect(fetch(`${origin}/broken`)).rejects.toThrow()
  expect(telemetry.count.mock.calls).toEqual([
    ['external_request.requests', { provider: 'local', outcome: 'failed', status_class: 'none' }],
  ])
})

it('leaves out requests to PostHog', async () => {
  stop()
  stop = observeOutboundRequests(telemetry, new Set([new URL(origin).host]))
  await (await fetch(origin)).text()
  expect(telemetry.count).not.toHaveBeenCalled()
})

it.each([
  ['https://content.dropboxapi.com', 'dropbox'],
  ['https://my-shop.myshopify.com', 'shopify'],
  ['https://dropboxapi.com.attacker.example', 'other'],
  ['https://notgithub.com', 'other'],
  ['http://localhost:7912', 'local'],
])('names %s as %s', (address, provider) => {
  expect(outboundProvider(address)).toBe(provider)
})
