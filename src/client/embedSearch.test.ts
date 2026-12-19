import { describe, expect, it } from 'vitest'
import { Route } from '../routes/r.$slug'

const validate = Route.options.validateSearch as (input: Record<string, unknown>) => unknown

describe('public request form search', () => {
  // Start writes the validated search back into the URL, so any other value would redirect the frame off the snippet's URL.
  it('keeps the embed flag as the snippet writes it, whether the router reads it as a number or a string', () => {
    expect([validate({ embed: 1 }), validate({ embed: '1' })]).toEqual([{ embed: 1 }, { embed: 1 }])
  })

  it('drops any other value', () => {
    expect([validate({}), validate({ embed: 'true' }), validate({ embed: 0 })]).toEqual([{}, {}, {}])
  })
})
