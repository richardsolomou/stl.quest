import { createHash, createPrivateKey } from 'node:crypto'
import { mobileAppId } from '../contracts/appLinks'
import type { NativePlatform } from '../contracts/nativeBridge'
import { APP_ATTEST_ENVIRONMENTS, verifyAppAssertion, verifyAppAttestation, type AppAttestEnvironment, type AttestedKey } from './appAttest'
import { hostedDeployment } from './hosted'
import { androidCertificateFingerprints, iosAppId } from './mobileAssociations'
import { acceptsPlayVerdict, playIntegrityDecoder, playServiceAccount, type PlayVerdict } from './playIntegrity'

const APP_ATTEST_ENVIRONMENT = 'STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT'
const PLAY_INTEGRITY_PROJECT = 'STLQUEST_HOSTED_PLAY_INTEGRITY_PROJECT_NUMBER'
const PLAY_INTEGRITY_SERVICE_ACCOUNT = 'STLQUEST_HOSTED_PLAY_INTEGRITY_SERVICE_ACCOUNT'

/** What a shell sends to prove a start came from it: an App Attest assertion, or a Play Integrity token. */
export type NativeStartProof = { keyId?: string; assertion?: string; integrityToken?: string }

/** Where the iOS keys this server attested are kept, and their counters moved on. */
export type AppAttestKeys = {
  /** The key attested against `environment`; a key from Apple's other service is no key at all. */
  find: (keyId: string, environment: AppAttestEnvironment) => Promise<AttestedKey | null>
  save: (key: AttestedKey, environment: AppAttestEnvironment) => Promise<void>
  /** Moves a key's counter from `from` to `to`, and says whether it did: false when another assertion moved it first. */
  advance: (keyId: string, from: number, to: number) => Promise<boolean>
}

/**
 * What binds a native sign-in start to the real STL Quest app on this deployment. Each platform is bound only when its
 * configuration is complete; with neither, nothing passes, and the app keeps to password sign-in.
 */
export type NativeAppBinding = {
  platforms: ReadonlySet<NativePlatform>
  /** What the shell needs before it can ask for a proof, sent with the nonce: Play's cloud project number. */
  shellSettings: (platform: NativePlatform) => Record<string, string>
  /** Keeps an iOS key whose attestation of `challenge` holds; false for any other. */
  registerKey: (keys: AppAttestKeys, input: { keyId: string; attestation: string; challenge: string }) => Promise<boolean>
  /** Whether `proof` is the platform's proof of exactly `clientData`, spending what it must so it never counts twice. */
  verifyStart: (keys: AppAttestKeys, platform: NativePlatform, proof: NativeStartProof, clientData: string) => Promise<boolean>
}

type Log = (event: string, detail: { reason: string }) => void

const configured = (name: string) => process.env[name]?.trim() || undefined
const reason = (error: unknown) => (error instanceof Error ? error.message : 'unreadable')

/**
 * App Attest's settings: on when `STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT` names Apple's service and the release team is
 * set. A setting it cannot read leaves the app on password sign-in, which beats failing the whole site.
 */
function appAttestConfig() {
  const service = configured(APP_ATTEST_ENVIRONMENT)
  if (!service) return null
  try {
    const apple = APP_ATTEST_ENVIRONMENTS.find((known) => known === service)
    if (!apple) throw new Error(`${APP_ATTEST_ENVIRONMENT} must be development or production`)
    const appId = iosAppId()
    if (!appId) throw new Error('STLQUEST_HOSTED_APPLE_TEAM_ID is not set')
    return { appId, service: apple }
  } catch (error) {
    return { unreadable: reason(error) }
  }
}

/**
 * Play Integrity's settings: on when the cloud project number, the decoding service account and the Play app-signing
 * certificate fingerprints are all set and readable.
 */
function playIntegrityConfig() {
  const project = configured(PLAY_INTEGRITY_PROJECT)
  const key = configured(PLAY_INTEGRITY_SERVICE_ACCOUNT)
  if (!project && !key) return null
  try {
    if (!project || !/^\d+$/.test(project)) throw new Error(`${PLAY_INTEGRITY_PROJECT} must be a Google Cloud project number`)
    if (!key) throw new Error(`${PLAY_INTEGRITY_SERVICE_ACCOUNT} is not set`)
    const fingerprints = androidCertificateFingerprints()
    if (!fingerprints) throw new Error('STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS is not set')
    const account = playServiceAccount(key, PLAY_INTEGRITY_SERVICE_ACCOUNT)
    // A key that won't import would fail every decode, so it leaves Android unbound instead.
    createPrivateKey(account.private_key)
    return { project, account, certificates: fingerprints.map((value) => Buffer.from(value.replaceAll(':', ''), 'hex')) }
  } catch (error) {
    return { unreadable: reason(error) }
  }
}

function appAttest(log: Log) {
  const config = appAttestConfig()
  if (!config) return null
  if (config.unreadable !== undefined) {
    log('native_app_attest_unreadable', { reason: config.unreadable })
    return null
  }
  const { appId, service } = config
  return {
    register: async (keys: AppAttestKeys, input: { keyId: string; attestation: string; challenge: string }) => {
      const key = verifyAppAttestation({ ...input, appId, environment: service })
      if (!key) return false
      await keys.save(key, service)
      return true
    },
    verify: async (keys: AppAttestKeys, proof: NativeStartProof, clientData: string) => {
      if (!proof.keyId || !proof.assertion) return false
      const key = await keys.find(proof.keyId, service)
      if (!key) return false
      const counter = verifyAppAssertion({ appId, assertion: proof.assertion, clientData, key })
      return counter !== null && (await keys.advance(key.keyId, key.counter, counter))
    },
  }
}

function playIntegrity(log: Log, decode?: (token: string) => Promise<PlayVerdict>) {
  const config = playIntegrityConfig()
  if (!config) return null
  if (config.unreadable !== undefined) {
    log('native_play_integrity_unreadable', { reason: config.unreadable })
    return null
  }
  const { account, certificates, project } = config
  const verdictOf = decode ?? playIntegrityDecoder(account, mobileAppId)
  return {
    project,
    verify: async (proof: NativeStartProof, clientData: string) => {
      // Only Play decides what a token is: Google documents a compact JWE for Classic requests alone, and a Standard
      // request's token, which the shell sends, has no documented shape and appears to be one base64url value without
      // dots. The spent nonce, the rate limit and the body's length cap keep each decode, which spends Play's daily
      // quota, to one real start.
      if (!proof.integrityToken) return false
      const requestHash = createHash('sha256').update(clientData, 'utf8').digest('hex')
      try {
        return acceptsPlayVerdict(await verdictOf(proof.integrityToken), { packageName: mobileAppId, requestHash, certificates })
      } catch (error) {
        log('native_play_integrity_failed', { reason: reason(error) })
        return false
      }
    },
  }
}

const UNBOUND: NativeAppBinding = {
  platforms: new Set(),
  shellSettings: () => ({}),
  registerKey: async () => false,
  verifyStart: async () => false,
}

/**
 * The binding this deployment's configuration turns on, read once from the environment; with none of it, nothing passes
 * and the app offers passwords. Only the hosted service binds: the store app opens only its host, and a self-hosted domain
 * cannot prove it belongs to the app. `decodePlayToken` stands in for Google's decoding API in tests.
 */
export function nativeAppBinding(options: { log?: Log; decodePlayToken?: (token: string) => Promise<PlayVerdict> } = {}): NativeAppBinding {
  if (!hostedDeployment()) return UNBOUND
  const log: Log = options.log ?? (() => {})
  const ios = appAttest(log)
  const android = playIntegrity(log, options.decodePlayToken)
  if (!ios && !android) return UNBOUND
  return {
    platforms: new Set([...(ios ? (['ios'] as const) : []), ...(android ? (['android'] as const) : [])]),
    shellSettings: (platform): Record<string, string> => (platform === 'android' && android ? { cloudProjectNumber: android.project } : {}),
    registerKey: async (keys, input) => (ios ? ios.register(keys, input) : false),
    verifyStart: async (keys, platform, proof, clientData) => {
      if (platform === 'ios') return ios ? ios.verify(keys, proof, clientData) : false
      return android ? android.verify(proof, clientData) : false
    },
  }
}
