import { describe, expect, it } from 'vitest'
import { acceptsPlayVerdict, playServiceAccount, type PlayVerdict } from './playIntegrity'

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
  ])('refuses %s', (_case, change) => {
    expect(acceptsPlayVerdict(verdict(change), expected)).toBe(false)
  })

  it('names the variable when the service account key cannot be read', () => {
    expect(() => playServiceAccount(Buffer.from('{"client_email":""}').toString('base64'), 'THE_VARIABLE')).toThrow('THE_VARIABLE')
  })
})
