import { describe, expect, it } from 'vitest'
import { RequestRefusal, isRequestRefusal } from './core/error'
import { decodesRefusals, requestRefusalAdapter, withRefusals } from './serialization'

describe('requestRefusalAdapter', () => {
  it('carries a refusal’s message and status across the wire', () => {
    const refusal = new RequestRefusal('quantity below started copies', 409)
    expect(requestRefusalAdapter.test(refusal)).toBe(true)
    const received = requestRefusalAdapter.fromSerializable(
      requestRefusalAdapter.toSerializable(refusal) as { message: string; status: number },
    )
    expect(isRequestRefusal(received)).toBe(true)
    expect(received).toMatchObject({ message: 'quantity below started copies', status: 409 })
  })

  it('leaves other errors to Start’s own handling', () => {
    expect(requestRefusalAdapter.test(new Error('upstream unavailable'))).toBe(false)
    expect(requestRefusalAdapter.test(new TypeError('Failed to fetch'))).toBe(false)
  })
})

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
