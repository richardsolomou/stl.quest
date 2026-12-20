import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeCbor, verifyAppAssertion, verifyAppAttestation } from './appAttest'

/** A real-shaped attestation from a throwaway CA standing in for Apple's, so the test needs no device. */
const fixture = JSON.parse(readFileSync(new URL('./appAttest.fixtures.json', import.meta.url), 'utf8')) as {
  appId: string
  challenge: string
  keyId: string
  attestation: string
  root: string
}
const attested = { ...fixture, environment: 'development' as const, now: new Date('2030-01-01T00:00:00Z') }

const sha256 = (...parts: Uint8Array[]) => {
  const digest = createHash('sha256')
  for (const part of parts) digest.update(part)
  return digest.digest()
}

/** CBOR for a map of text keys to byte strings, which is all an assertion holds. */
function cborMap(entries: Record<string, Buffer>) {
  const head = (major: number, length: number) =>
    length < 24 ? Buffer.from([(major << 5) | length]) : Buffer.from([(major << 5) | 25, length >> 8, length & 0xff])
  return Buffer.concat([
    head(5, Object.keys(entries).length),
    ...Object.entries(entries).flatMap(([key, value]) => [head(3, key.length), Buffer.from(key), head(2, value.length), value]),
  ])
}

describe('App Attest attestations', () => {
  it('keeps the key an attestation of this challenge proves, for this app and environment', () => {
    expect(verifyAppAttestation(attested)).toMatchObject({ keyId: fixture.keyId, counter: 0 })
  })

  it.each<[string, Partial<Parameters<typeof verifyAppAttestation>[0]>]>([
    ['another challenge', { challenge: 'another-challenge' }],
    ['another app', { appId: 'ABCDE12345.quest.other' }],
    ['the production service, for a development key', { environment: 'production' }],
    ['another key identifier', { keyId: Buffer.alloc(32, 7).toString('base64') }],
    ["a chain that ends at Apple's root rather than its own", { root: undefined }],
    ['a time after its certificates expire', { now: new Date('2200-01-01T00:00:00Z') }],
    ['bytes that are not an attestation', { attestation: Buffer.from('not cbor').toString('base64') }],
  ])('refuses an attestation checked against %s', (_case, change) => {
    expect(verifyAppAttestation({ ...attested, ...change })).toBeNull()
  })
})

describe('App Attest assertions', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const key = { keyId: 'key', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), counter: 4 }
  const appId = 'ABCDE12345.quest.stl'
  const assertion = (clientData: string, counter: number, signedFor = appId) => {
    const count = Buffer.alloc(4)
    count.writeUInt32BE(counter)
    const authenticatorData = Buffer.concat([sha256(Buffer.from(signedFor)), Buffer.from([0x40]), count])
    const signature = sign('sha256', sha256(authenticatorData, sha256(Buffer.from(clientData))), privateKey)
    return cborMap({ signature, authenticatorData }).toString('base64')
  }

  it('returns the counter an assertion of this client data moves the key to', () => {
    expect(verifyAppAssertion({ appId, assertion: assertion('start', 5), clientData: 'start', key })).toBe(5)
  })

  it.each([
    ['another start', assertion('another start', 5)],
    ['a counter that has not moved', assertion('start', 4)],
    ['another app', assertion('start', 5, 'ABCDE12345.quest.other')],
  ])('refuses an assertion for %s', (_case, sent) => {
    expect(verifyAppAssertion({ appId, assertion: sent, clientData: 'start', key })).toBeNull()
  })
})

describe('CBOR', () => {
  it.each([
    ['trailing bytes', Buffer.from([0x01, 0x01])],
    ['a tag', Buffer.from([0xc0, 0x01])],
    ['an item that ends early', Buffer.from([0x42, 0x01])],
    ['a map key that is not text', Buffer.from([0xa1, 0x01, 0x01])],
    ['an array longer than its input', Buffer.from([0x9a, 0xff, 0xff, 0xff, 0xff, 0x01])],
    ['arrays nested past what their input holds', Buffer.from([0x9a, 0x00, 0x10, 0x00, 0x00, 0x9a, 0x00, 0x10, 0x00, 0x00])],
    ['a map longer than its input', Buffer.from([0xba, 0xff, 0xff, 0xff, 0xff, 0x61, 0x61, 0x01])],
  ])('refuses %s', (_case, bytes) => {
    expect(() => decodeCbor(bytes)).toThrow()
  })
})
