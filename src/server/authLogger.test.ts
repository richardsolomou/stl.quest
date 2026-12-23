import { APIError } from 'better-auth/api'
import { DrizzleQueryError } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { logAuthMessage } from './authLogger'
import { logger, setTelemetryExporters } from './logger'

const exception = vi.fn()
const log = vi.fn()
const originalLevel = logger.level

beforeEach(() => {
  exception.mockClear()
  log.mockClear()
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  logger.level = 'info'
  setTelemetryExporters({ exception, log })
})
afterEach(() => {
  logger.level = originalLevel
  setTelemetryExporters(undefined)
  vi.restoreAllMocks()
})

it('reports a failed query during sign-up without the person’s details', () => {
  const failure = new DrizzleQueryError('insert into "user" values ($1, $2)', ['Ada Lovelace', 'ada@person.test'], new Error('refused'))
  logAuthMessage('error', `Failed: ${failure.message}`, failure, { email: 'ada@person.test', name: 'Ada Lovelace' })
  expect(exception).toHaveBeenCalledOnce()
  expect(JSON.stringify([log.mock.calls, (exception.mock.calls[0][0] as Error).message])).not.toMatch(/ada/i)
})

it('reports a failed Stripe webhook, which is logged as text alone', () => {
  logAuthMessage('error', 'Stripe webhook failed. Error: Failed query: update "subscription"\nparams: ada@person.test')
  expect((exception.mock.calls[0][0] as Error).message).toBe('Stripe webhook failed. Error: Failed query: update "subscription"')
})

it('reports an error logged in place of a message', () => {
  const failure = new Error('Stripe is unavailable')
  logAuthMessage('error', failure)
  expect(exception).toHaveBeenCalledWith(failure, { event: 'authentication_log' })
})

it.each([
  ['a refusal meant for the person', [new APIError('FORBIDDEN', { message: 'sign-up is closed' })]],
  ['a line without an error', []],
])('logs %s as a warning', (_name, details) => {
  logAuthMessage('error', 'Invalid password', ...details)
  expect(exception).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ level: 40, msg: 'Invalid password' }))
})
