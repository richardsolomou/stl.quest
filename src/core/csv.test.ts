import { describe, expect, it } from 'vitest'
import { toCsv } from './csv'

describe('toCsv', () => {
  it('joins rows with CRLF and quotes fields with commas, quotes, or line breaks', () => {
    expect(
      toCsv([
        ['Printer', 'Hours'],
        ['Prusa, MK4', 1.5],
        ['The "big" one', 2],
        ['Two\nlines', 0],
      ]),
    ).toBe('Printer,Hours\r\n"Prusa, MK4",1.5\r\n"The ""big"" one",2\r\n"Two\nlines",0\r\n')
  })

  it('keeps a name that looks like a formula as text, but not a negative number', () => {
    expect(toCsv([['=HYPERLINK("x")', '+1', '@me', -3]])).toBe('"\'=HYPERLINK(""x"")",\'+1,\'@me,-3\r\n')
  })

  it('leaves a missing number empty', () => {
    expect(toCsv([['A', Number.NaN]])).toBe('A,\r\n')
  })
})
