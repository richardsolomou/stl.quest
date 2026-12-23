import { DrizzleQueryError } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger, logJobFailure, setTelemetryExporters } from './logger'
import { withRequestContext } from './requestContext'

const originalLevel = logger.level

afterEach(() => {
  logger.level = originalLevel
  setTelemetryExporters(undefined)
})

describe('server logger telemetry', () => {
  it('forwards logged errors to error tracking', () => {
    const exception = vi.fn()
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    logger.level = 'error'
    setTelemetryExporters({ exception, log: vi.fn() })
    const failure = new Error('database unavailable')

    logger.error({ err: failure }, 'request failed')

    expect(exception).toHaveBeenCalledWith(failure, {})
    output.mockRestore()
  })

  it('forwards redacted structured records to log export', () => {
    const log = vi.fn()
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    logger.level = 'error'
    setTelemetryExporters({ exception: vi.fn(), log })

    logger.error(
      {
        password: 'secret',
        relativePath: 'private/model.stl',
        requestId: 'request-id',
        err: { config: { headers: { authorization: 'Bearer nested-secret' }, refreshToken: 'nested-token' } },
      },
      'request failed',
    )

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        password: '[Redacted]',
        relativePath: '[Redacted]',
        requestId: 'request-id',
        err: { config: { headers: { authorization: '[Redacted]' }, refreshToken: '[Redacted]' } },
        msg: 'request failed',
      }),
    )
    expect(output).not.toHaveBeenCalledWith(expect.stringContaining('nested-secret'))
    expect(output).not.toHaveBeenCalledWith(expect.stringContaining('nested-token'))
    output.mockRestore()
  })
})

describe('private values in errors', () => {
  it('leaves a failed query’s values out of the log, its export, and error tracking', () => {
    const [exception, log] = [vi.fn(), vi.fn()]
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    logger.level = 'error'
    setTelemetryExporters({ exception, log })

    logger.error({ err: new DrizzleQueryError('select $1', ['Ada Lovelace'], new Error('refused')) }, 'request failed')

    const everything = JSON.stringify([log.mock.calls, output.mock.calls, (exception.mock.calls[0][0] as Error).message])
    expect(everything).toContain('Failed query: select $1')
    expect(everything).not.toContain('Ada Lovelace')
    output.mockRestore()
  })

  it('masks an email address a mail server repeats', () => {
    const log = vi.fn()
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    logger.level = 'warn'
    setTelemetryExporters({ exception: vi.fn(), log })
    logger.warn({ err: new Error('550 <ada@person.test> unknown') }, 'could not send')
    expect(JSON.stringify([log.mock.calls, output.mock.calls])).not.toContain('ada@person.test')
    output.mockRestore()
  })
})

describe('logJobFailure', () => {
  it.each([
    [false, 1],
    [true, 0],
  ])('reports to error tracking only when a job starts failing (repeated: %s)', (repeated, reports) => {
    const [exception, log] = [vi.fn(), vi.fn()]
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    logger.level = 'warn'
    setTelemetryExporters({ exception, log })
    logJobFailure(new Error('down'), repeated, { event: 'webhook_prune_failed' }, 'pruning failed')
    expect([exception.mock.calls.length, log.mock.calls.length]).toEqual([reports, 1])
    output.mockRestore()
  })
})

describe('server logger request context', () => {
  it('keeps each line’s fields on that line while the request context carries', async () => {
    const log = vi.fn()
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    logger.level = 'info'
    setTelemetryExporters({ exception: vi.fn(), log })
    const request = new Request('http://localhost/api/example', { method: 'POST', headers: { 'x-request-id': 'http-request' } })

    await withRequestContext(request, async () => {
      logger.info({ event: 'first', slot_wait_ms: 12, request_id: 'print-request' }, 'first line')
      logger.info({ event: 'second' }, 'second line')
      return new Response(null, { status: 204 })
    })

    const [first, second, completed] = log.mock.calls.map(([record]) => record as Record<string, unknown>)
    expect(first).toMatchObject({ event: 'first', slot_wait_ms: 12, request_id: 'print-request' })
    expect(second).toMatchObject({ event: 'second', request_id: 'http-request' })
    expect(second).not.toHaveProperty('slot_wait_ms')
    expect(completed).toMatchObject({ event: 'http_request', status: 204, request_id: 'http-request' })
    expect(completed).not.toHaveProperty('slot_wait_ms')
    output.mockRestore()
  })
})
