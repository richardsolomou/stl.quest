import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { signClaims, verifyClaims } from './signedClaims'

const schema = z.strictObject({ id: z.string(), expiresAt: z.number().int() })

describe('signed claims', () => {
  it('verifies claims for the purpose and secret they were signed with, until they expire', () => {
    const { payload, signature } = signClaims('secret', 'one', { id: 'a', expiresAt: 100 })

    expect(verifyClaims('secret', 'one', schema, payload, signature, 100)).toEqual({ id: 'a', expiresAt: 100 })
    expect(verifyClaims('secret', 'one', schema, payload, signature, 101)).toBeUndefined()
    expect(verifyClaims('secret', 'another', schema, payload, signature, 0)).toBeUndefined()
    expect(verifyClaims('other secret', 'one', schema, payload, signature, 0)).toBeUndefined()
  })

  it('refuses an altered payload, signature, or claims of another shape', () => {
    const { payload, signature } = signClaims('secret', 'one', { id: 'a', expiresAt: 100 })
    const altered = Buffer.from(JSON.stringify({ id: 'b', expiresAt: 100 })).toString('base64url')
    const extra = signClaims('secret', 'one', { id: 'a', expiresAt: 100, admin: true })

    expect(verifyClaims('secret', 'one', schema, altered, signature, 0)).toBeUndefined()
    expect(
      verifyClaims('secret', 'one', schema, payload, `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`, 0),
    ).toBeUndefined()
    expect(verifyClaims('secret', 'one', schema, extra.payload, extra.signature, 0)).toBeUndefined()
  })
})
