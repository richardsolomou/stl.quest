import { DrizzleQueryError } from 'drizzle-orm'
import postgres, { type PostgresError } from 'postgres'

/**
 * The fields of a Postgres error that name what broke without the data it broke on. `detail` (`Key (email)=(…)`,
 * `Failing row contains (…)`), `where`, `hint` and the driver's `parameters` can hold a row, so they stay behind; `query`
 * is the statement's text with its values as placeholders.
 */
const POSTGRES_FIELDS = ['code', 'severity', 'constraint_name', 'table_name', 'column_name', 'schema_name', 'routine', 'query'] as const

/**
 * `error` as it may be logged, captured, or sent to the browser: a failed query keeps its SQL, SQLSTATE, and constraint,
 * but not the values it was sent with, which are people's own data. An error that wraps one, as a cause or as one of
 * an `AggregateError`'s errors, comes back as a copy that wraps the cleaned one; any other error comes back as it is.
 */
export function withoutBoundValues(error: unknown, cleaned = new Map<unknown, unknown>()): unknown {
  if (!(error instanceof Error)) return error
  // One error can appear twice, as an `AggregateError`'s cause and one of its errors; a cycle stops at itself.
  if (cleaned.has(error)) return cleaned.get(error)
  cleaned.set(error, error)
  const result =
    error instanceof DrizzleQueryError
      ? withoutParams(error, cleaned)
      : error instanceof postgres.PostgresError
        ? withoutRow(error)
        : withCleanParts(error, cleaned)
  cleaned.set(error, result)
  return result
}

/**
 * One message of an exception as PostHog received it, for an error that skipped `withoutBoundValues`: Drizzle's params
 * are cut, and a Postgres message, whose SQLSTATE PostHog does not carry, is cut at its first quote, unless `withoutRow` cleaned it
 * already.
 */
export function withoutValuesInMessage(type: unknown, message: string) {
  const cut = message.replace(/\nparams: [\s\S]*$/, '')
  return type === 'PostgresError' && !CLEANED.test(cut) ? withoutQuotedValue(cut) : cut
}

function withoutParams(error: DrizzleQueryError, cleaned: Map<unknown, unknown>) {
  const message = `Failed query: ${error.query}`
  return Object.assign(copyOf(error, message, withoutBoundValues(error.cause, cleaned)), { query: error.query })
}

function withoutRow(error: PostgresError) {
  const text = dataException(error.code) ? withoutQuotedValue(error.message) : error.message
  const constraint = error.constraint_name ? `, constraint ${error.constraint_name}` : ''
  // PostHog keeps an error's name, message and stack but not its fields, so the message carries what names the failure.
  const cleaned = copyOf(error, `${text} (SQLSTATE ${error.code}${constraint})`)
  for (const field of POSTGRES_FIELDS) if (error[field] !== undefined) Object.assign(cleaned, { [field]: error[field] })
  return cleaned
}

function withCleanParts(error: Error, cleaned: Map<unknown, unknown>) {
  const cause = withoutBoundValues(error.cause, cleaned)
  const members = error instanceof AggregateError ? (error.errors as unknown[]) : []
  const cleanedMembers = members.map((member) => withoutBoundValues(member, cleaned))
  if (cause === error.cause && cleanedMembers.every((member, index) => member === members[index])) return error
  const base = error instanceof AggregateError ? new AggregateError(cleanedMembers, error.message) : new Error(error.message)
  // The wrapper's own fields, such as a code, describe the wrapper and stay; its cause is the cleaned one.
  return copyOf(error, error.message, cause, Object.assign(base, error))
}

/** SQLSTATE class 22, data exceptions, whose messages quote the rejected value, as in `invalid input syntax for type uuid: "…"`. */
const dataException = (code: string | undefined) => code?.startsWith('22') ?? false

/**
 * Postgres quotes a rejected value without escaping its quotes, where it sits differs between messages (`for type uuid:
 * "…"`, `value "…" is out of range`), and the quotes differ between languages, so everything from the first quote on goes.
 */
const withoutQuotedValue = (message: string) => message.replace(/["'`«»„“”‘’][\s\S]*/, '…')

/** What `withoutRow` ends a cleaned message with. */
const CLEANED = / \(SQLSTATE [\dA-Z]{5}(?:, constraint [^()]*)?\)$/

/**
 * A plain error named like `error` with `message`, whose stack keeps only the original's frames. The original message
 * is cut off the stack first, since a bound value in it can hold lines shaped like frames; a stack that does not
 * repeat it keeps none.
 */
function copyOf(error: Error, message: string, cause?: unknown, cleaned: Error = new Error(message)) {
  cleaned.name = error.name
  if (cause !== undefined) cleaned.cause = cause
  const stack = error.stack ?? ''
  const end = stack.indexOf(error.message)
  const frames =
    end < 0
      ? []
      : stack
          .slice(end + error.message.length)
          .split('\n')
          .filter((line) => /^\s+at /.test(line))
  cleaned.stack = [`${error.name}: ${message}`, ...frames].join('\n')
  return cleaned
}

/**
 * An address in free text, such as a mail server's refusal; the last label is letters only, so `package@1.2.3` stays. Every
 * part is bounded, because the text can come from a request and an open-ended pattern would take quadratic time on it.
 */
const EMAIL_ADDRESS = /[^\s<>()",;:@/]{1,64}@(?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24}/gi

/** `text` with every email address masked, because an error's message can repeat the address it failed for. */
export const withoutEmailAddresses = (text: string) => (text.includes('@') ? text.replace(EMAIL_ADDRESS, '[email]') : text)
