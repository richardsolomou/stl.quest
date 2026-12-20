import { createHash, timingSafeEqual, verify, X509Certificate, type KeyObject } from 'node:crypto'

/**
 * Apple's App Attest root, from https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem (SHA-256
 * fingerprint 1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32).
 */
export const APP_ATTEST_ROOT = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`

/** Which App Attest service signed a key: Xcode and development-signed builds use `development`, TestFlight and the stores `production`. */
export const APP_ATTEST_ENVIRONMENTS = ['development', 'production'] as const
export type AppAttestEnvironment = (typeof APP_ATTEST_ENVIRONMENTS)[number]

const AAGUID: Record<AppAttestEnvironment, Buffer> = {
  development: Buffer.from('appattestdevelop', 'ascii'),
  production: Buffer.concat([Buffer.from('appattest', 'ascii'), Buffer.alloc(7)]),
}
/** 1.2.840.113635.100.8.2, the credential certificate's extension that carries the attestation's nonce. */
const NONCE_EXTENSION = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x08, 0x02])
const MAX_CBOR_DEPTH = 8

const sha256 = (...parts: Uint8Array[]) => {
  const digest = createHash('sha256')
  for (const part of parts) digest.update(part)
  return digest.digest()
}
const same = (left: Uint8Array, right: Uint8Array) => left.length === right.length && timingSafeEqual(left, right)

type Cbor = number | string | boolean | null | Buffer | Cbor[] | { [key: string]: Cbor }

/**
 * Reads the CBOR that App Attest sends, which needs only integers, byte and text strings, arrays, maps with text keys and
 * the simple values; anything else, a truncated item or trailing bytes refuse the whole object.
 */
export function decodeCbor(input: Uint8Array): Cbor {
  const bytes = Buffer.from(input)
  let offset = 0
  const take = (count: number) => {
    if (count < 0 || offset + count > bytes.length) throw new Error('CBOR ends early')
    const slice = bytes.subarray(offset, offset + count)
    offset += count
    return slice
  }
  const argument = (info: number) => {
    if (info < 24) return info
    if (info === 24) return take(1)[0]
    if (info === 25) return take(2).readUInt16BE(0)
    if (info === 26) return take(4).readUInt32BE(0)
    throw new Error('CBOR length is out of range')
  }
  const item = (depth: number): Cbor => {
    if (depth > MAX_CBOR_DEPTH) throw new Error('CBOR nests too deep')
    const initial = take(1)[0]
    const major = initial >> 5
    const info = initial & 0x1f
    if (major === 7) {
      if (info === 20) return false
      if (info === 21) return true
      if (info === 22) return null
      throw new Error('CBOR simple value is not supported')
    }
    const value = argument(info)
    if (major === 0) return value
    if (major === 1) return -1 - value
    if (major === 2) return Buffer.from(take(value))
    if (major === 3) return take(value).toString('utf8')
    // Each item takes at least a byte, so a count the rest of the input can't hold is refused before anything is made.
    if ((major === 4 || major === 5) && value * (major === 5 ? 2 : 1) > bytes.length - offset) throw new Error('CBOR ends early')
    if (major === 4) {
      const array: Cbor[] = []
      for (let index = 0; index < value; index += 1) array.push(item(depth + 1))
      return array
    }
    if (major === 5) {
      const map: { [key: string]: Cbor } = {}
      for (let index = 0; index < value; index += 1) {
        const key = item(depth + 1)
        if (typeof key !== 'string' || Object.hasOwn(map, key)) throw new Error('CBOR map key is not a unique string')
        map[key] = item(depth + 1)
      }
      return map
    }
    throw new Error('CBOR tag is not supported')
  }
  const value = item(0)
  if (offset !== bytes.length) throw new Error('CBOR has trailing bytes')
  return value
}

type Der = { tag: number; content: Buffer; next: number }

/** One DER element at `offset`: its tag, its content and where the next element starts. */
function der(bytes: Buffer, offset: number): Der {
  if (offset + 2 > bytes.length) throw new Error('DER ends early')
  const tag = bytes[offset]
  if ((tag & 0x1f) === 0x1f) throw new Error('DER tag is not supported')
  let length = bytes[offset + 1]
  let start = offset + 2
  if (length & 0x80) {
    const count = length & 0x7f
    if (count < 1 || count > 4 || start + count > bytes.length) throw new Error('DER length is out of range')
    length = bytes.subarray(start, start + count).reduce((total, byte) => total * 256 + byte, 0)
    start += count
  }
  if (start + length > bytes.length) throw new Error('DER ends early')
  return { tag, content: bytes.subarray(start, start + length), next: start + length }
}

function derChildren(content: Buffer) {
  const children: Der[] = []
  for (let offset = 0; offset < content.length;) {
    const child = der(content, offset)
    children.push(child)
    offset = child.next
  }
  return children
}

/** The nonce Apple wrote into the credential certificate, or null when it carries none. */
function certificateNonce(certificate: X509Certificate) {
  const [tbs] = derChildren(der(certificate.raw, 0).content)
  const extensions = tbs && derChildren(tbs.content).find((child) => child.tag === 0xa3)
  if (!extensions) return null
  for (const extension of derChildren(der(extensions.content, 0).content)) {
    const parts = derChildren(extension.content)
    const id = parts[0]
    const value = parts.at(-1)
    if (!id || id.tag !== 0x06 || !same(id.content, NONCE_EXTENSION) || !value || value.tag !== 0x04) continue
    const sequence = der(value.content, 0)
    const tagged = derChildren(sequence.content).find((child) => child.tag === 0xa1)
    const nonce = tagged && der(tagged.content, 0)
    return nonce?.tag === 0x04 ? Buffer.from(nonce.content) : null
  }
  return null
}

/** The uncompressed P-256 point Apple's key identifier is the SHA-256 of. */
function uncompressedPoint(key: KeyObject) {
  const jwk = key.export({ format: 'jwk' })
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) throw new Error('App Attest key is not P-256')
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
}

type AuthenticatorData = { rpIdHash: Buffer; counter: number; aaguid?: Buffer; credentialId?: Buffer }

function authenticatorData(data: Buffer, attested: boolean): AuthenticatorData {
  if (data.length < 37) throw new Error('authenticator data is too short')
  const parsed: AuthenticatorData = { rpIdHash: data.subarray(0, 32), counter: data.readUInt32BE(33) }
  if (!attested) return parsed
  if (data.length < 55) throw new Error('authenticator data has no attested credential')
  const length = data.readUInt16BE(53)
  if (data.length < 55 + length) throw new Error('authenticator data ends early')
  return { ...parsed, aaguid: data.subarray(37, 53), credentialId: data.subarray(55, 55 + length) }
}

const isMap = (value: Cbor | undefined): value is { [key: string]: Cbor } =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !Buffer.isBuffer(value)

/** A key this server attested: Apple's identifier for it in base64, its public key as base64 SPKI DER, and its counter. */
export type AttestedKey = { keyId: string; publicKey: string; counter: number }

/**
 * Checks a key attestation as Apple describes (https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server):
 * the certificate chain ends at Apple's root, the credential certificate's nonce is the SHA-256 of the authenticator data
 * and the challenge's hash, its key is the one named, and the authenticator data names this app, a zero counter, the
 * expected environment and the same key. Returns the key to keep, or null for any attestation that fails.
 */
export function verifyAppAttestation(input: {
  appId: string
  attestation: string
  challenge: string
  environment: AppAttestEnvironment
  keyId: string
  now?: Date
  root?: string
}): AttestedKey | null {
  try {
    const keyId = Buffer.from(input.keyId, 'base64')
    if (keyId.length !== 32) return null
    const object = decodeCbor(Buffer.from(input.attestation, 'base64'))
    if (!isMap(object) || object.fmt !== 'apple-appattest' || !isMap(object.attStmt) || !Buffer.isBuffer(object.authData)) return null
    const chain = object.attStmt.x5c
    if (!Array.isArray(chain) || chain.length !== 2) return null
    const [credential, intermediate] = chain.map((certificate) => (Buffer.isBuffer(certificate) ? new X509Certificate(certificate) : null))
    const root = new X509Certificate(input.root ?? APP_ATTEST_ROOT)
    const now = input.now ?? new Date()
    const current = (certificate: X509Certificate) => new Date(certificate.validFrom) <= now && now <= new Date(certificate.validTo)
    if (
      !credential ||
      !intermediate ||
      ![credential, intermediate, root].every(current) ||
      !intermediate.checkIssued(root) ||
      !intermediate.verify(root.publicKey) ||
      !credential.checkIssued(intermediate) ||
      !credential.verify(intermediate.publicKey)
    ) {
      return null
    }
    const nonce = certificateNonce(credential)
    const expected = sha256(object.authData, sha256(Buffer.from(input.challenge, 'utf8')))
    if (!nonce || !same(nonce, expected)) return null
    const point = uncompressedPoint(credential.publicKey)
    if (!same(sha256(point), keyId)) return null
    const data = authenticatorData(object.authData, true)
    if (
      !same(data.rpIdHash, sha256(Buffer.from(input.appId, 'utf8'))) ||
      data.counter !== 0 ||
      !data.aaguid ||
      !same(data.aaguid, AAGUID[input.environment]) ||
      !data.credentialId ||
      !same(data.credentialId, keyId)
    ) {
      return null
    }
    return {
      keyId: keyId.toString('base64'),
      publicKey: credential.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      counter: 0,
    }
  } catch {
    return null
  }
}

/**
 * Checks an assertion from a key this server attested: the authenticator data names this app, its counter has moved past
 * the one kept, and the key signed the SHA-256 of the authenticator data and the client data's hash. Returns the new
 * counter, which the caller must store only if nothing moved it meanwhile, or null for an assertion that fails.
 */
export function verifyAppAssertion(input: { appId: string; assertion: string; clientData: string; key: AttestedKey }) {
  try {
    const object = decodeCbor(Buffer.from(input.assertion, 'base64'))
    if (!isMap(object) || !Buffer.isBuffer(object.signature) || !Buffer.isBuffer(object.authenticatorData)) return null
    const data = authenticatorData(object.authenticatorData, false)
    if (!same(data.rpIdHash, sha256(Buffer.from(input.appId, 'utf8'))) || data.counter <= input.key.counter) return null
    const nonce = sha256(object.authenticatorData, sha256(Buffer.from(input.clientData, 'utf8')))
    const publicKey = { key: Buffer.from(input.key.publicKey, 'base64'), format: 'der' as const, type: 'spki' as const }
    return verify('sha256', nonce, publicKey, object.signature) ? data.counter : null
  } catch {
    return null
  }
}
