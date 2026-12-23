import { DrizzleQueryError } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from './logger'
import { currentRequestLogContext } from './requestContext'
import { mutationRpc, rpc } from './rpc'
import { withServerFunction } from './serverFunction'

const ambient = vi.hoisted(() => ({ request: undefined as Request | undefined }))
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => {
    if (!ambient.request) throw new Error('no request context')
    return ambient.request
  },
}))

let logged: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  logged = vi.spyOn(logger, 'error').mockImplementation(() => logger)
})
afterEach(() => {
  ambient.request = undefined
  vi.restoreAllMocks()
})

describe('rpc', () => {
  it('returns the result of its work', async () => {
    await expect(rpc(() => 'loaded')).resolves.toBe('loaded')
  })

  it('turns a thrown response into an error carrying its body', async () => {
    await expect(rpc(() => Promise.reject(new Response('not found', { status: 404 })))).rejects.toThrow('not found')
  })

  it('marks a client error response as a refusal carrying its status', async () => {
    ambient.request = new Request('https://app.example/_serverFn/abc', { method: 'POST', headers: { 'x-stlquest-refusals': '1' } })
    const refusal = await rpc(() => Promise.reject(new Response('quantity below started copies', { status: 409 }))).catch(
      (error: unknown) => error,
    )
    expect(refusal).toMatchObject({ name: 'RequestRefusal', message: 'quantity below started copies', status: 409 })
  })

  it('sends a refusal as a plain error to a tab that cannot decode one', async () => {
    ambient.request = new Request('https://app.example/_serverFn/abc', { method: 'POST' })
    const refusal = await rpc(() => Promise.reject(new Response('quantity below started copies', { status: 409 }))).catch(
      (error: unknown) => error,
    )
    expect(refusal).toMatchObject({ name: 'Error', message: 'quantity below started copies' })
  })

  it('leaves a server error response a plain error', async () => {
    const failure = await rpc(() => Promise.reject(new Response('upstream unavailable', { status: 502 }))).catch((error: unknown) => error)
    expect(failure).toMatchObject({ name: 'Error', message: 'upstream unavailable' })
  })

  it('leaves a client error response unreported', async () => {
    await expect(rpc(() => Promise.reject(new Response('sign in first', { status: 401 })))).rejects.toThrow('sign in first')
    expect(logged).not.toHaveBeenCalled()
  })

  it('reports a server error response with its status', async () => {
    await expect(rpc(() => Promise.reject(new Response('upstream unavailable', { status: 502 })))).rejects.toThrow('upstream unavailable')
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'server_function_failed', status: 502 }), 'server function failed')
  })

  it('reports an unexpected failure with the request and server function', async () => {
    ambient.request = new Request('https://app.example/_serverFn/abc', { method: 'POST' })
    const failure = new Error('broken')
    await expect(withServerFunction({ name: 'saveNote', filename: 'notes.ts' }, () => rpc(() => Promise.reject(failure)))).rejects.toBe(
      failure,
    )
    expect(logged).toHaveBeenCalledWith(
      { err: failure, event: 'server_function_failed', method: 'POST', path: '/_serverFn/abc', function: 'saveNote' },
      'server function failed',
    )
  })
})

describe('what a server function’s failure carries', () => {
  it('runs with a request context for logs and telemetry', async () => {
    ambient.request = new Request('https://app.example/_serverFn/abc', { headers: { 'x-request-id': 'call' } })
    await expect(rpc(() => currentRequestLogContext())).resolves.toMatchObject({ request_id: 'call' })
  })

  it('answers a failed query without the values it was sent with', async () => {
    const failure = new DrizzleQueryError('select $1', ['Ada Lovelace'], new Error('refused'))
    await expect(rpc(() => Promise.reject(failure))).rejects.toMatchObject({ message: 'Failed query: select $1' })
  })
})

describe('mutationRpc', () => {
  it('runs work for a same-origin request', async () => {
    ambient.request = new Request('https://app.example/action', { method: 'POST', headers: { origin: 'https://app.example' } })
    await expect(mutationRpc(() => 'saved')).resolves.toBe('saved')
  })

  it('rejects a cross-origin request before running work', async () => {
    const work = vi.fn()
    const request = new Request('https://app.example/action', { method: 'POST', headers: { origin: 'https://attacker.example' } })
    await expect(mutationRpc(work, request)).rejects.toThrow('cross-origin mutation rejected')
    expect(work).not.toHaveBeenCalled()
  })

  it('rejects when no request is available', async () => {
    await expect(mutationRpc(() => 'saved')).rejects.toThrow('mutation request is unavailable')
  })
})
