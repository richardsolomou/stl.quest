import { describe, expect, it } from 'vitest'
import { RequestRefusal, isRequestRefusal } from './core/error'
import { requestRefusalAdapter } from './serialization'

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
