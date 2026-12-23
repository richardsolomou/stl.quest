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

describe('withoutEmailAddresses', () => {
  it('masks the address a mail server repeats', () => {
    expect(withoutEmailAddresses('550 5.1.1 <ada.l+x@mail.person.test>: user unknown')).toBe('550 5.1.1 <[email]>: user unknown')
  })

  it('leaves package versions in a stack alone', () => {
    const frame = 'at /app/node_modules/.pnpm/@posthog+core@1.68.0/node_modules/@posthog/core/dist/index.mjs:1:2'
    expect(withoutEmailAddresses(frame)).toBe(frame)
  })
})
