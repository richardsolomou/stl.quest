import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttestedKey } from './appAttest'
import { nativeAppBinding, type AppAttestKeys } from './nativeAttestation'
import type { PlayVerdict } from './playIntegrity'

const fingerprint = Array(32).fill('AB').join(':')
const serviceAccount = (privateKey: string) =>
  Buffer.from(JSON.stringify({ client_email: 'verifier@example.test', private_key: privateKey })).toString('base64')
const { privateKey: playKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const account = serviceAccount(playKey.export({ format: 'pem', type: 'pkcs8' }))
const hosted = { STLQUEST_HOSTED: 'true' }
const ios = { STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT: 'production', STLQUEST_HOSTED_APPLE_TEAM_ID: 'ABCDE12345' }
const android = {
  STLQUEST_HOSTED_PLAY_INTEGRITY_PROJECT_NUMBER: '123456789',
  STLQUEST_HOSTED_PLAY_INTEGRITY_SERVICE_ACCOUNT: account,
  STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS: fingerprint,
}
const SETTINGS = [...Object.keys(hosted), ...Object.keys(ios), ...Object.keys(android)]
/** A token in the compact JWE shape of a Classic request's token. */
const integrityToken = 'eyJhbGciOiJBMjU2S1cifQ.a2V5.aXY.Y2lwaGVy.dGFn'

function configure(environment: Record<string, string>) {
  for (const name of SETTINGS) vi.stubEnv(name, environment[name] ?? '')
}

/** Keys nothing reads: the settings tests never reach App Attest's store. */
const noKeys: AppAttestKeys = { find: async () => null, save: async () => {}, advance: async () => false }

afterEach(() => vi.unstubAllEnvs())

describe('binding native sign-in to the app', () => {
  it.each<[string, Record<string, string>, string[]]>([
    ['nothing configured', hosted, []],
    ['App Attest', { ...hosted, ...ios }, ['ios']],
    ['Play Integrity', { ...hosted, ...android }, ['android']],
    ['both', { ...hosted, ...ios, ...android }, ['ios', 'android']],
    ['both, on a self-hosted install', { ...ios, ...android }, []],
    ['an unknown Apple service', { ...hosted, ...ios, STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT: 'staging' }, []],
    ['App Attest without a team', { ...hosted, STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT: 'production' }, []],
    ['Play Integrity without the signing certificate', { ...hosted, ...android, STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS: '' }, []],
    ['Play Integrity with an unreadable key', { ...hosted, ...android, STLQUEST_HOSTED_PLAY_INTEGRITY_SERVICE_ACCOUNT: 'not-json' }, []],
    [
      'Play Integrity with a private key that will not import',
      {
        ...hosted,
        ...android,
        STLQUEST_HOSTED_PLAY_INTEGRITY_SERVICE_ACCOUNT: serviceAccount('-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----'),
      },
      [],
    ],
  ])('binds the platforms of %s', (_case, environment, platforms) => {
    configure(environment)
    expect([...nativeAppBinding().platforms]).toEqual(platforms)
  })

  it('reports a setting it cannot read instead of failing the site, without its value', () => {
    configure({
      ...hosted,
      ...ios,
      STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT: 'staging',
      ...android,
      STLQUEST_HOSTED_PLAY_INTEGRITY_PROJECT_NUMBER: 'x',
    })
    const logged: unknown[] = []
    nativeAppBinding({ log: (event, detail) => logged.push([event, detail]) })
    expect(logged).toEqual([
      ['native_app_attest_unreadable', { reason: 'STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT must be development or production' }],
      [
        'native_play_integrity_unreadable',
        { reason: 'STLQUEST_HOSTED_PLAY_INTEGRITY_PROJECT_NUMBER must be a Google Cloud project number' },
      ],
    ])
  })

  it('proves nothing and registers no key when unbound', async () => {
    configure({ ...ios, ...android })
    const binding = nativeAppBinding()
    expect([
      await binding.verifyStart(noKeys, 'android', { integrityToken }, 'the start'),
      await binding.registerKey(noKeys, { keyId: 'k', attestation: 'a', challenge: 'c' }),
      binding.shellSettings('android'),
    ]).toEqual([false, false, {}])
  })
})

describe('Play Integrity start proofs', () => {
  const verdict = (start: string): PlayVerdict => ({
    tokenPayloadExternal: {
      requestDetails: {
        requestPackageName: 'quest.stl',
        requestHash: createHash('sha256').update(start).digest('hex'),
        timestampMillis: Date.now(),
      },
      appIntegrity: {
        appRecognitionVerdict: 'PLAY_RECOGNIZED',
        packageName: 'quest.stl',
        certificateSha256Digest: [Buffer.alloc(32, 0xab).toString('base64url')],
      },
      deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
    },
  })

  it("checks Play's verdict for the hex SHA-256 of exactly this start", async () => {
    configure({ ...hosted, ...android })
    const binding = nativeAppBinding({ decodePlayToken: async () => verdict('the start') })
    expect([
      await binding.verifyStart(noKeys, 'android', { integrityToken }, 'the start'),
      await binding.verifyStart(noKeys, 'android', { integrityToken }, 'another start'),
      await binding.verifyStart(noKeys, 'android', {}, 'the start'),
      await binding.verifyStart(noKeys, 'ios', { integrityToken }, 'the start'),
      binding.shellSettings('android'),
      binding.shellSettings('ios'),
    ]).toEqual([true, false, false, false, { cloudProjectNumber: '123456789' }, {}])
  })

  // Google documents no shape for a Standard request's token, so Play alone decides what one is.
  it.each(['opaque-standard-token', 'a.b.c'])('lets Play decide whether %j is an integrity token', async (token) => {
    configure({ ...hosted, ...android })
    const decode = vi.fn(async () => verdict('the start'))
    const binding = nativeAppBinding({ decodePlayToken: decode })
    expect(await binding.verifyStart(noKeys, 'android', { integrityToken: token }, 'the start')).toBe(true)
    expect(decode).toHaveBeenCalledWith(token)
  })

  it('refuses an empty token before asking Play', async () => {
    configure({ ...hosted, ...android })
    const decode = vi.fn(async () => verdict('the start'))
    const binding = nativeAppBinding({ decodePlayToken: decode })
    expect(await binding.verifyStart(noKeys, 'android', { integrityToken: '' }, 'the start')).toBe(false)
    expect(decode).not.toHaveBeenCalled()
  })

  it('refuses a start when Play cannot be asked, and says why', async () => {
    configure({ ...hosted, ...android })
    const logged: string[] = []
    const binding = nativeAppBinding({
      decodePlayToken: async () => {
        throw new Error('Play Integrity answered 503')
      },
      log: (event) => logged.push(event),
    })
    expect(await binding.verifyStart(noKeys, 'android', { integrityToken }, 'the start')).toBe(false)
    expect(logged).toEqual(['native_play_integrity_failed'])
  })
})

describe('App Attest start proofs', () => {
  const sha256 = (...parts: Uint8Array[]) => {
    const digest = createHash('sha256')
    for (const part of parts) digest.update(part)
    return digest.digest()
  }
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const stored: AttestedKey = {
    keyId: 'k'.repeat(43) + '=',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    counter: 4,
  }
  const assertion = (clientData: string, counter: number) => {
    const count = Buffer.alloc(4)
    count.writeUInt32BE(counter)
    const authenticatorData = Buffer.concat([sha256(Buffer.from('ABCDE12345.quest.stl')), Buffer.from([0x40]), count])
    const signature = sign('sha256', sha256(authenticatorData, sha256(Buffer.from(clientData))), privateKey)
    const head = (major: number, length: number) =>
      length < 24 ? Buffer.from([(major << 5) | length]) : Buffer.from([(major << 5) | 24, length])
    return Buffer.concat([
      head(5, 2),
      head(3, 9),
      Buffer.from('signature'),
      head(2, signature.length),
      signature,
      head(3, 17),
      Buffer.from('authenticatorData'),
      head(2, authenticatorData.length),
      authenticatorData,
    ]).toString('base64')
  }
  /** One key, kept against the production service, whose counter only moves from the value it holds. */
  const keys = () => {
    const key = { ...stored }
    const advanced: number[] = []
    const store: AppAttestKeys = {
      find: async (keyId, environment) => (keyId === key.keyId && environment === 'production' ? { ...key } : null),
      save: async () => {},
      advance: async (_keyId, from, to) => {
        if (from !== key.counter) return false
        key.counter = to
        advanced.push(to)
        return true
      },
    }
    return { store, advanced }
  }

  it('accepts an assertion of exactly this start from a kept key, and moves its counter', async () => {
    configure({ ...hosted, ...ios })
    const { store, advanced } = keys()
    const binding = nativeAppBinding()
    expect(await binding.verifyStart(store, 'ios', { keyId: stored.keyId, assertion: assertion('the start', 5) }, 'the start')).toBe(true)
    expect(advanced).toEqual([5])
  })

  it.each<[string, () => { keyId?: string; assertion?: string; integrityToken?: string }]>([
    ['another start', () => ({ keyId: stored.keyId, assertion: assertion('another start', 5) })],
    ['a counter that has not moved', () => ({ keyId: stored.keyId, assertion: assertion('the start', 4) })],
    ['a key the server never kept', () => ({ keyId: 'z'.repeat(43) + '=', assertion: assertion('the start', 5) })],
    ['no assertion', () => ({ keyId: stored.keyId })],
    ['a Play token', () => ({ integrityToken })],
  ])('refuses %s', async (_case, proof) => {
    configure({ ...hosted, ...ios })
    expect(await nativeAppBinding().verifyStart(keys().store, 'ios', proof(), 'the start')).toBe(false)
  })

  it('refuses an assertion replayed after the counter moved past it', async () => {
    configure({ ...hosted, ...ios })
    const { store } = keys()
    const binding = nativeAppBinding()
    const proof = { keyId: stored.keyId, assertion: assertion('the start', 5) }
    expect([
      await binding.verifyStart(store, 'ios', proof, 'the start'),
      await binding.verifyStart(store, 'ios', proof, 'the start'),
    ]).toEqual([true, false])
  })

  it('looks a key up only against the configured Apple service', async () => {
    configure({ ...hosted, ...ios, STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT: 'development' })
    expect(
      await nativeAppBinding().verifyStart(keys().store, 'ios', { keyId: stored.keyId, assertion: assertion('the start', 5) }, 'the start'),
    ).toBe(false)
  })

  it("refuses an attestation that does not chain to Apple's root", async () => {
    configure({ ...hosted, ...ios })
    const fixture = JSON.parse(readFileSync(new URL('./appAttest.fixtures.json', import.meta.url), 'utf8')) as {
      challenge: string
      keyId: string
      attestation: string
    }
    const saved: unknown[] = []
    const store = { ...noKeys, save: async (key: AttestedKey) => void saved.push(key) }
    expect(
      await nativeAppBinding().registerKey(store, { keyId: fixture.keyId, attestation: fixture.attestation, challenge: fixture.challenge }),
    ).toBe(false)
    expect(saved).toEqual([])
  })
})
