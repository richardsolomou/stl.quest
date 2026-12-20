import { describe, expect, it } from 'vitest'
import { decodesRefusals, withRefusals } from './refusalMarker'

describe('withRefusals', () => {
  it('marks a call as able to decode refusals and keeps its own headers', () => {
    const headers = new Headers(withRefusals({ method: 'POST', headers: { 'content-type': 'application/json' } }).headers)
    expect(headers.get('content-type')).toBe('application/json')
    expect(decodesRefusals(new Request('https://app.example/_serverFn/abc', { headers }))).toBe(true)
  })

  it('leaves a call from an older tab unmarked', () => {
    expect(decodesRefusals(new Request('https://app.example/_serverFn/abc'))).toBe(false)
    expect(decodesRefusals(undefined)).toBe(false)
  })
})
