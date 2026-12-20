import {
  NATIVE_AUTH_RETURN_ATTEMPT,
  NATIVE_AUTH_RETURN_CODE,
  NATIVE_AUTH_RETURN_ERROR,
  NATIVE_AUTH_RETURN_PATH,
  nativeAuthErrorCode,
  nativeAuthKeyClientData,
  nativeAuthStartClientData,
} from '../../src/contracts/nativeAuth.ts'
import { APP_URL } from './navigation'
import { pendingNativeAuth, type AuthSessionRequest, type NativeAuthAnswer, type PendingNativeAuth } from './nativeAuth'

/** iOS hands an authentication session's answer to an https address only from 17.4; before it, only to a custom scheme. */
const IOS_HTTPS_CALLBACK = [17, 4] as const
/** As long as the server keeps an answer, so a stored answer is dropped once nobody could collect it. */
const EXCHANGE_MILLISECONDS = 3 * 60 * 1000
/** The server's refusal of a key or start whose proof does not show it came from this app. */
const APP_NOT_PROVEN = 'app_not_proven'
/** What App Attest says when the Secure Enclave no longer holds the key, as after a reinstall that kept the keychain. */
const INVALID_KEY = 'ERR_APP_INTEGRITY_INVALID_KEY'
const RETURN_CODE = /^[\w-]{32,128}$/

/** App Attest on iOS: the key this install registered with the server, and the Secure Enclave that signs with it. */
export type AppAttestDevice = {
  storedKey(): Promise<string | null>
  storeKey(keyId: string | null): Promise<void>
  generateKey(): Promise<string>
  attestKey(keyId: string, challenge: string): Promise<string>
  generateAssertion(keyId: string, challenge: string): Promise<string>
}

/** Play Integrity on Android: a token provider prepared for the server's Cloud project. */
export type PlayIntegrityDevice = {
  prepare(cloudProjectNumber: string): Promise<void>
  request(requestHash: string): Promise<string>
}

/**
 * The device's half of a provider sign-in: randomness and SHA-256, posts to the server as the app itself, App Attest on
 * iOS or Play Integrity on Android, and the system browser that returns only on the verified https address.
 */
export type VerifiedAuthDevice = {
  randomBytes: (count: number) => Uint8Array
  sha256: (value: string) => Promise<Uint8Array>
  fetch(url: string, init: RequestInit): Promise<Response>
  /** Opens the provider and resolves with the address it returned on, or null when the person closed it. */
  open(url: string, returnUrl: URL): Promise<string | null>
} & ({ platform: 'ios'; appAttest: AppAttestDevice } | { platform: 'android'; playIntegrity: PlayIntegrityDevice })

/** How a provider sign-in ended: an answer for the web view to collect, the person closing it, or a refusal to report. */
export type VerifiedSignIn =
  | { kind: 'answered'; pending: PendingNativeAuth & { answer: NativeAuthAnswer } }
  | { kind: 'closed' }
  | { kind: 'refused'; error: string }

/** The server would not let this app start a sign-in: it could not prove the app, or the deployment keeps it off. */
export class VerifiedAuthRefused extends Error {
  constructor(readonly reason: string) {
    super(`Native sign-in refused: ${reason}`)
  }
}

/** Whether this iOS version can take an authentication session's answer on the https return address. */
export function iosHasHttpsCallback(version: string | number) {
  const [major = 0, minor = 0] = String(version).split('.').map(Number)
  return major > IOS_HTTPS_CALLBACK[0] || (major === IOS_HTTPS_CALLBACK[0] && minor >= IOS_HTTPS_CALLBACK[1])
}

/**
 * Whether this device can prove its starts and take the verified return: App Attest and an https callback on iOS, Chrome's
 * Auth Tab on Android. A device that cannot never announces the sign-in, so the server offers it passwords only.
 */
export function supportsVerifiedAuth(device: { platform: string; version: string | number; appAttest: boolean; authTab: boolean }) {
  if (device.platform === 'ios') return device.appAttest && iosHasHttpsCallback(device.version)
  return device.platform === 'android' && device.authTab
}

/** The address the provider's callback sends the browser back to, which only this app receives. */
export function verifiedReturnUrl(appUrl = APP_URL) {
  return new URL(NATIVE_AUTH_RETURN_PATH.slice(1), appUrl)
}

/**
 * Reads the address the browser returned on for `attempt`: the completion code, or why it was refused. Any other address,
 * or a return for another attempt, is refused.
 */
export function readVerifiedReturn(
  url: string,
  attempt: string,
  appUrl = APP_URL,
): { kind: 'code'; code: string } | { kind: 'refused'; error: string } {
  const returned = URL.parse(url)
  const expected = verifiedReturnUrl(appUrl)
  const query = returned?.searchParams
  if (
    !query ||
    returned.origin !== expected.origin ||
    returned.pathname !== expected.pathname ||
    query.get(NATIVE_AUTH_RETURN_ATTEMPT) !== attempt
  )
    return { kind: 'refused', error: 'authentication_failed' }
  if (query.has(NATIVE_AUTH_RETURN_ERROR))
    return { kind: 'refused', error: nativeAuthErrorCode(query.get(NATIVE_AUTH_RETURN_ERROR) ?? undefined) }
  const code = query.get(NATIVE_AUTH_RETURN_CODE)
  return code && RETURN_CODE.test(code) ? { kind: 'code', code } : { kind: 'refused', error: 'authentication_failed' }
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The JSON a server answer holds, or the refusal it says, read from Better Auth's error message. */
async function serverAnswer<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null
  if (response.status === 403) throw new VerifiedAuthRefused(typeof body?.message === 'string' ? body.message : 'forbidden')
  throw new Error(`Native sign-in failed (${response.status})`)
}

/**
 * Posts JSON to a native sign-in endpoint under `/api/auth/native-auth-token/` as the app itself, never as the web view's
 * session. Android's networking shares the web view's cookie store whatever the request asks, so it names the site's origin,
 * which Better Auth asks of any post that carries a cookie.
 */
async function endpoint<T>(device: VerifiedAuthDevice, appUrl: string, path: string, body: Record<string, unknown>) {
  const url = new URL(`api/auth/native-auth-token/${path}`, appUrl)
  const headers = { 'content-type': 'application/json', origin: url.origin }
  return await serverAnswer<T>(await device.fetch(url.href, { method: 'POST', credentials: 'omit', headers, body: JSON.stringify(body) }))
}

const nonce = (device: VerifiedAuthDevice, appUrl: string) =>
  endpoint<{ nonce: string; cloudProjectNumber?: string }>(device, appUrl, 'nonce', { platform: device.platform })

/** The App Attest key this install proves its starts with, attesting a new one to the server when it has none. */
async function appAttestKey(device: VerifiedAuthDevice, appAttest: AppAttestDevice, appUrl: string) {
  const stored = await appAttest.storedKey()
  if (stored) return stored
  const keyId = await appAttest.generateKey()
  const { nonce: issued } = await nonce(device, appUrl)
  const attestation = await appAttest.attestKey(keyId, nativeAuthKeyClientData({ origin: new URL(appUrl).origin, nonce: issued, keyId }))
  await endpoint(device, appUrl, 'key', { nonce: issued, keyId, attestation })
  await appAttest.storeKey(keyId)
  return keyId
}

/** The Play Integrity project each device's provider was last prepared for in this process; Google expires a provider. */
const preparedPlayIntegrity = new WeakMap<object, string>()

/** A Play Integrity token for `requestHash`, preparing the provider once, and again when one prepared earlier fails. */
async function playIntegrityToken(playIntegrity: PlayIntegrityDevice, project: string, requestHash: string) {
  const prepare = async () => {
    preparedPlayIntegrity.delete(playIntegrity)
    await playIntegrity.prepare(project)
    preparedPlayIntegrity.set(playIntegrity, project)
  }
  const reused = preparedPlayIntegrity.get(playIntegrity) === project
  if (!reused) await prepare()
  try {
    return await playIntegrity.request(requestHash)
  } catch (error) {
    if (!reused) throw error
    await prepare()
    return await playIntegrity.request(requestHash)
  }
}

/**
 * Readies the platform's proof, registering an App Attest key first when this install has none, and resolves with what
 * proves exactly one start's client data.
 */
async function prover(device: VerifiedAuthDevice, appUrl: string) {
  if (device.platform === 'ios') {
    const { appAttest } = device
    const keyId = await appAttestKey(device, appAttest, appUrl)
    return async (clientData: string) => {
      const assertion = await appAttest.generateAssertion(keyId, clientData).catch((error: unknown) => {
        // A reinstall keeps the stored key id but empties the Secure Enclave; any other failure keeps the key for a later try.
        throw (error as { code?: unknown } | null)?.code === INVALID_KEY ? new VerifiedAuthRefused(APP_NOT_PROVEN) : error
      })
      return { keyId, assertion }
    }
  }
  const { playIntegrity } = device
  return async (clientData: string, cloudProjectNumber?: string) => {
    if (!cloudProjectNumber) throw new Error('The server named no Play Integrity project')
    return { integrityToken: await playIntegrityToken(playIntegrity, cloudProjectNumber, hex(await device.sha256(clientData))) }
  }
}

async function startOnce(request: AuthSessionRequest, device: VerifiedAuthDevice, appUrl: string, now: number) {
  const pending = await pendingNativeAuth(request, device.randomBytes, device.sha256, now)
  const prove = await prover(device, appUrl)
  const issued = await nonce(device, appUrl)
  const start = { ...request, platform: device.platform, nonce: issued.nonce, challenge: pending.challenge }
  const proof = await prove(nativeAuthStartClientData({ ...start, origin: new URL(appUrl).origin }), issued.cloudProjectNumber)
  const started = await endpoint<{ url: string; id: string; token: string }>(device, appUrl, 'start', { ...start, ...proof })
  return { pending, started }
}

/**
 * Proves a provider start to the server, so only this app can start it. When the server or App Attest no longer accepts
 * the stored App Attest key, the shell drops it and proves the start once more with a fresh one.
 */
async function provenStart(request: AuthSessionRequest, device: VerifiedAuthDevice, appUrl: string, now: number) {
  const storedKey = device.platform === 'ios' ? await device.appAttest.storedKey() : null
  try {
    return await startOnce(request, device, appUrl, now)
  } catch (error) {
    if (device.platform !== 'ios' || !storedKey || !(error instanceof VerifiedAuthRefused) || error.reason !== APP_NOT_PROVEN) throw error
    await device.appAttest.storeKey(null)
    return await startOnce(request, device, appUrl, now)
  }
}

/**
 * Runs a provider's sign-in for the page's `request`: proves the start, opens the provider in the system browser, and
 * reads the verified https return. The answer pairs the return's completion code with the attempt token and the PKCE
 * verifier only this shell holds, and lives as long as the server keeps it. Throws when the start fails, a
 * `VerifiedAuthRefused` when the server would not let this app start one.
 */
export async function signInWithProvider(
  request: AuthSessionRequest,
  device: VerifiedAuthDevice,
  appUrl = APP_URL,
  clock = Date.now,
): Promise<VerifiedSignIn> {
  const { pending, started } = await provenStart(request, device, appUrl, clock())
  const returned = await device.open(started.url, verifiedReturnUrl(appUrl))
  if (returned === null) return { kind: 'closed' }
  const read = readVerifiedReturn(returned, started.id, appUrl)
  if (read.kind === 'refused') return read
  const answer = { id: started.id, token: started.token, code: read.code, verifier: pending.verifier, next: request.next }
  return { kind: 'answered', pending: { ...pending, answer, expiresAt: clock() + EXCHANGE_MILLISECONDS } }
}
