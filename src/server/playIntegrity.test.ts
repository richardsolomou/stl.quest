import { generateKeyPairSync } from 'node:crypto'
import { importSPKI, jwtVerify } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptsPlayVerdict, playIntegrityDecoder, playServiceAccount, type PlayVerdict } from './playIntegrity'

const certificate = Buffer.alloc(32, 9)
const now = Date.UTC(2027, 0, 10)
const expected = { packageName: 'quest.stl', requestHash: 'a'.repeat(64), certificates: [certificate], now }

function verdict(change: (payload: PlayVerdict['tokenPayloadExternal']) => void = () => {}): PlayVerdict {
  const payload: PlayVerdict['tokenPayloadExternal'] = {
    requestDetails: { requestPackageName: 'quest.stl', requestHash: 'a'.repeat(64), timestampMillis: now - 1000 },
    appIntegrity: {
      appRecognitionVerdict: 'PLAY_RECOGNIZED',
      packageName: 'quest.stl',
      certificateSha256Digest: [certificate.toString('base64url')],
    },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
  }
  change(payload)
  return { tokenPayloadExternal: payload }
}

describe('Play Integrity verdicts', () => {
  it('accepts a fresh verdict for this request from the Play-installed app on a device with integrity', () => {
    expect(acceptsPlayVerdict(verdict(), expected)).toBe(true)
  })

  it.each<[string, (payload: PlayVerdict['tokenPayloadExternal']) => void]>([
    ['another request', (payload) => (payload.requestDetails.requestHash = 'b'.repeat(64))],
    ['another package', (payload) => (payload.requestDetails.requestPackageName = 'quest.other')],
    ['another installed app', (payload) => (payload.appIntegrity.packageName = 'quest.other')],
    ['a stale request', (payload) => (payload.requestDetails.timestampMillis = now - 10 * 60 * 1000)],
    ['a request from the future', (payload) => (payload.requestDetails.timestampMillis = now + 10 * 60 * 1000)],
    ['an app Play does not recognize', (payload) => (payload.appIntegrity.appRecognitionVerdict = 'UNRECOGNIZED_VERSION')],
    [
      'another signing certificate',
      (payload) => (payload.appIntegrity.certificateSha256Digest = [Buffer.alloc(32, 1).toString('base64url')]),
    ],
    ['a device without device integrity', (payload) => (payload.deviceIntegrity = { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] })],
    ['an emulator with no device verdict', (payload) => (payload.deviceIntegrity = {})],
    // A license tester's verdict is whatever Play Console was told to answer, not what the device showed.
    ["a tester's verdict Play Console made up", (payload) => (payload.testingDetails = { isTestingResponse: true })],
  ])('refuses %s', (_case, change) => {
    expect(acceptsPlayVerdict(verdict(change), expected)).toBe(false)
  })

  it('names the variable when the service account key cannot be read', () => {
    expect(() => playServiceAccount(Buffer.from('{"client_email":""}').toString('base64'), 'THE_VARIABLE')).toThrow('THE_VARIABLE')
  })
})

describe("Google's Play Integrity decoder", () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const account = { client_email: 'verifier@example.test', private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }) }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  /** Google's two endpoints as the decoder meets them, recording each request; `answers` overrides a response. */
  function google(answers: { token?: () => Response; decode?: () => Response } = {}) {
    const requests: { url: string; headers: Headers; body: string }[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push({ url, headers: new Headers(init.headers), body: init.body as string })
      if (url === 'https://oauth2.googleapis.com/token')
        return answers.token?.() ?? json({ access_token: `access-${requests.length}`, expires_in: 3600 })
      return answers.decode?.() ?? json({ tokenPayloadExternal: verdict().tokenPayloadExternal })
    })
    return requests
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("signs in as the service account, then decodes the token through the app's endpoint", async () => {
    const requests = google()

    expect(await playIntegrityDecoder(account, 'quest.stl')('the.integrity..token.jwe')).toEqual(verdict())

    const [token, decode] = requests
    const grant = new URLSearchParams(token!.body)
    expect(grant.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const { payload } = await jwtVerify(
      grant.get('assertion')!,
      await importSPKI(publicKey.export({ format: 'pem', type: 'spki' }), 'RS256'),
    )
    expect(payload).toMatchObject({
      iss: 'verifier@example.test',
      aud: 'https://oauth2.googleapis.com/token',
      scope: 'https://www.googleapis.com/auth/playintegrity',
    })
    expect(decode!.url).toBe('https://playintegrity.googleapis.com/v1/quest.stl:decodeIntegrityToken')
    expect(decode!.headers.get('authorization')).toBe('Bearer access-1')
    expect(JSON.parse(decode!.body)).toEqual({ integrity_token: 'the.integrity..token.jwe' })
  })

  it("keeps Google's mark on a tester's verdict", async () => {
    const tested = verdict((payload) => (payload.testingDetails = { isTestingResponse: true }))
    google({ decode: () => json(tested) })

    expect(await playIntegrityDecoder(account, 'quest.stl')('token')).toEqual(tested)
  })

  it('reuses its access token until a minute before it expires, then signs in again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    const requests = google()
    const decode = playIntegrityDecoder(account, 'quest.stl')

    await decode('first')
    vi.setSystemTime(now + 58 * 60 * 1000)
    await decode('second')
    vi.setSystemTime(now + 59 * 60 * 1000 + 1)
    await decode('third')

    expect(requests.map(({ url, headers }) => (url.includes('oauth2') ? 'token' : headers.get('authorization')))).toEqual([
      'token',
      'Bearer access-1',
      'Bearer access-1',
      'token',
      'Bearer access-4',
    ])
  })

  it.each<[string, { token?: () => Response; decode?: () => Response }]>([
    ['Google refuses the service account', { token: () => json({ error: 'invalid_grant' }, 400) }],
    ['Google cannot decode the token', { decode: () => json({ error: { code: 400 } }, 400) }],
    ['Google answers without a verdict', { decode: () => json({}) }],
  ])('fails when %s, so the start is refused', async (_case, answers) => {
    google(answers)
    await expect(playIntegrityDecoder(account, 'quest.stl')('the.integrity..token.jwe')).rejects.toThrow()
  })
})
