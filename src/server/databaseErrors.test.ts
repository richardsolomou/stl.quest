import { DrizzleQueryError } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { withoutBoundValues, withoutEmailAddresses, withoutValuesInMessage } from './databaseErrors'

const query = 'select * from "user" where email = $1'
const failedQuery = () => new DrizzleQueryError(query, ['ada@person.test'], new Error('connection refused'))

const everythingIn = (error: unknown) => {
  const { name, message, stack, cause, ...fields } = error as Error
  return JSON.stringify([name, message, stack, fields, cause instanceof Error ? [cause.message, cause.stack] : cause])
}

describe('withoutBoundValues', () => {
  it('keeps a failed query’s SQL and cause but not its values', () => {
    const cleaned = withoutBoundValues(failedQuery()) as Error
    expect(cleaned.message).toBe(`Failed query: ${query}`)
    expect((cleaned.cause as Error).message).toBe('connection refused')
    expect(everythingIn(cleaned)).not.toContain('ada@person.test')
  })

  it('keeps the frames of the stack', () => {
    expect((withoutBoundValues(failedQuery()) as Error).stack).toContain('databaseErrors.test.ts')
  })

  it('cleans a failed query another error wraps', () => {
    const wrapped = Object.assign(new Error('could not save', { cause: failedQuery() }), { code: 'SAVE' })
    const cleaned = withoutBoundValues(wrapped) as Error & { code: string }
    expect([cleaned.message, cleaned.code]).toEqual(['could not save', 'SAVE'])
    expect(everythingIn(cleaned)).not.toContain('ada@person.test')
  })

  it('returns any other error as it is', () => {
    const error = new Error('broken')
    expect(withoutBoundValues(error)).toBe(error)
  })
})

it('cuts the values from a message PostHog already parsed', () => {
  expect(withoutValuesInMessage('Error', `Failed query: ${query}\nparams: ada@person.test,line\ntwo`)).toBe(`Failed query: ${query}`)
})

it.each([
  ['invalid input syntax for type uuid: "Ada"', 'invalid input syntax for type uuid: …'],
  ['syntaxe en entrée invalide pour le type uuid : « Ada »', 'syntaxe en entrée invalide pour le type uuid : …'],
  ['relation "requests" does not exist (SQLSTATE 42P01)', 'relation "requests" does not exist (SQLSTATE 42P01)'],
])('reads the Postgres message %s as %s', (message, cleaned) => {
  expect(withoutValuesInMessage('PostgresError', message)).toBe(cleaned)
})

describe('withoutEmailAddresses', () => {
  it('masks a whole address with an apostrophe in it', () => {
    expect(withoutEmailAddresses("550 <pat.o'brien@person.test>")).toBe('550 <[email]>')
  })

  it.each([
    ['no address', 'a'.repeat(200_000)],
    ['an address that never ends', `${'a'.repeat(100_000)}@${'a-'.repeat(50_000)}`],
    ['many separators', '@a.'.repeat(60_000)],
  ])('stays fast on a long request path with %s', (_name, text) => {
    const startedAt = performance.now()
    withoutEmailAddresses(text)
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })

  it('masks the address a mail server repeats', () => {
    expect(withoutEmailAddresses('550 5.1.1 <ada.l+x@mail.person.test>: user unknown')).toBe('550 5.1.1 <[email]>: user unknown')
  })

  it('leaves package versions in a stack alone', () => {
    const frame = 'at /app/node_modules/.pnpm/@posthog+core@1.68.0/node_modules/@posthog/core/dist/index.mjs:1:2'
    expect(withoutEmailAddresses(frame)).toBe(frame)
  })
})
