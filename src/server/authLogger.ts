import { isAPIError } from 'better-auth/api'
import { withoutValuesInMessage } from './databaseErrors'
import { logger } from './logger'

type AuthLogLevel = 'debug' | 'info' | 'warn' | 'error'

/**
 * Better Auth's own log lines, through the server logger, whose cleaning and telemetry they otherwise skip: a failed query
 * would print the name and address it was sent with. An error is reported to error tracking; an answer meant for the person
 * signing in, and a line without an error, is a warning at most. Other arguments can hold an account's details, so they
 * are left out. Some of its handlers log the caught error in place of a message, whatever its types say.
 */
export function logAuthMessage(level: AuthLogLevel, message: unknown, ...details: unknown[]) {
  const text = typeof message === 'string' ? withoutValuesInMessage(undefined, message) : 'authentication failed'
  const thrown = [message, ...details].find((detail) => detail instanceof Error)
  // The Stripe plugin writes a failed webhook into the message alone, and an unsynced subscription needs attention.
  const error = thrown ?? (text.startsWith('Stripe webhook failed') ? new Error(text) : undefined)
  const refused = isAPIError(error) && error.status !== 'INTERNAL_SERVER_ERROR'
  const fault = level === 'error' && error !== undefined && !refused
  logger[level === 'error' && !fault ? 'warn' : level]({ event: 'authentication_log', ...(error ? { err: error } : {}) }, text)
}
