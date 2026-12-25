/**
 * The contract between the web application and the native iOS and Android shells in `mobile/`.
 *
 * The shell names itself in its web view's user agent: `STLQuestNative/<version> (<platform>; <capability>,<capability>)`.
 * Both platforms set the user agent natively when they create the web view, so the page reads it from the very first
 * script, and every request the page makes carries it. The page checks one capability at a time and never a version, so it
 * keeps working in an ordinary browser and in an older shell that lacks a capability.
 *
 * Store policy keys on the platform alone, never `supportsNative`. Purchases follow the session's `billing.available`,
 * which the session server function turns off for the app from the request's user agent, so server-rendered pages hide
 * them too; client code that needs the check elsewhere asks `isNativeShell()` in `src/client/nativeBridge.ts`. The platform is in every shell's token,
 * old or new, and `nativePlatformFromUserAgent` reads it even from a token this page cannot otherwise parse, so the policy
 * fails closed in every shell version.
 *
 * A feature that needs the shell adds its capability name to `NATIVE_CAPABILITIES` and its message types to `NativeMessage`
 * in its own pull request. Capability names are fixed for the life of the shell's process: the same list for every user,
 * never per-user state, because they travel in the user agent of every request. A capability may depend on what the device
 * supports, as `verified-auth-session` does. The first pull request that ships a capability also gives the
 * shell's web view an `onMessage` handler; react-native-webview adds `window.ReactNativeWebView` only then, so until it does
 * `supportsNative()` is false everywhere.
 */

import type { SocialAuthProvider } from '../core/socialAuthProviders'
import type { NativeAuthAction } from './nativeAuth'

/** The product token the shell adds to its web view's user agent. */
export const NATIVE_USER_AGENT_PRODUCT = 'STLQuestNative'

export const NATIVE_PLATFORMS = ['ios', 'android'] as const

export type NativePlatform = (typeof NATIVE_PLATFORMS)[number]

/** Where the page runs, as telemetry's anonymous `app_platform` property reports it. */
export type AppPlatform = NativePlatform | 'web'

/**
 * What a shell can do for the page, as fixed names.
 *
 * - `verified-auth-session`: signs in to or links any provider in the system browser, since providers refuse an embedded
 *   web view. The shell proves each start with App Attest or Play Integrity and takes the browser's verified https return
 *   (`NATIVE_AUTH_RETURN_PATH`), so another app on the phone can neither start a sign-in nor collect one. The server offers
 *   providers to the app only on this capability.
 * - `push`: the shell answers `push-token` with this device's Expo push token, showing the system prompt only when the page
 *   says so, and opens the app-relative destination of a tapped notification inside the web view.
 * - `push-question-ids`: the shell's `push-token` answer carries the id of the question it answers. A shell built before
 *   it answers without one, so the page matches answers by id only on this capability and otherwise takes any answer.
 * - `download`: the shell downloads a file of the app itself and offers it in the share sheet. A page that opens the file
 *   instead has the server send it twice on iOS, since the shell learns of a download only from the web view's own request.
 */
export const NATIVE_CAPABILITIES = ['verified-auth-session', 'push', 'push-question-ids', 'download'] as const

export type NativeCapability = (typeof NATIVE_CAPABILITIES)[number]

/**
 * Asks the shell to run a provider's sign-in, or a link to the account the web view is signed in as, in the system
 * browser. The shell makes the PKCE pair itself, so the page never holds the verifier that collects the answer.
 */
export type NativeAuthSessionMessage = {
  type: 'auth-session'
  action: NativeAuthAction
  provider: SocialAuthProvider
  /** Where the web view lands once the answer is collected, as a path inside the application, before its base path. */
  next: string
  requestSignUp: boolean
}

/** A message the page posts to the shell; each capability adds its own. */
export type NativeMessage = NativeAuthSessionMessage | NativePushQuestion | NativeDownloadMessage

/** Asks the shell to download a file of the app, by its whole address. */
export type NativeDownloadMessage = { type: 'download'; url: string }

/**
 * Asks the shell for this device's push answer. `id` names the question, and the shell repeats it in its answer, so a late
 * answer to a question the page gave up on never answers a later one. A page built before ids sends none, and its answer
 * carries none.
 */
export type NativePushQuestion = { type: 'push-token'; prompt: boolean; id?: string }

/** A push question's id: long enough that a page never repeats one, even across reloads. */
export const NATIVE_PUSH_QUESTION_ID = /^[\w-]{16,64}$/

/** Events the shell dispatches on `window` to answer the page, with the answer as the event's `detail`. */
export const NATIVE_EVENTS = { push: 'stlquest-native-push' } as const

/**
 * What the shell said about notifications on this device: a token once they are allowed, or why there is none. `unavailable`
 * means this app build can never have a token; `failed` means it could not get one this time, such as while offline.
 */
export type NativePushAnswer = { status: 'granted'; token: string } | { status: 'denied' | 'undetermined' | 'unavailable' | 'failed' }

/** Longer than any Expo push token; the server checks the exact shape. */
const MAX_PUSH_TOKEN_LENGTH = 256

/** Longer than any message the page sends, so the shell never parses an unbounded string. */
const MAX_MESSAGE_LENGTH = 1_024

/** Room for a batch download, whose address names every file. */
const MAX_DOWNLOAD_MESSAGE_LENGTH = 65_536

/** The fields of a message the page posted, or none for one that is too long or no object. */
function messageFields(raw: unknown, maxLength: number): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length > maxLength) return {}
  try {
    const message: unknown = JSON.parse(raw)
    return message && typeof message === 'object' ? (message as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The file the page asks for, or null for any other message. The shell still checks that the address is the app's own. */
export function parseNativeDownload(raw: unknown): NativeDownloadMessage | null {
  const { type, url } = messageFields(raw, MAX_DOWNLOAD_MESSAGE_LENGTH)
  return type === 'download' && typeof url === 'string' ? { type, url } : null
}

/** The push question the page asks, or null for anything else. */
export function parseNativeMessage(raw: unknown): NativePushQuestion | null {
  const { type, prompt, id } = messageFields(raw, MAX_MESSAGE_LENGTH)
  if (type !== 'push-token' || typeof prompt !== 'boolean') return null
  if (id === undefined) return { type, prompt }
  return typeof id === 'string' && NATIVE_PUSH_QUESTION_ID.test(id) ? { type, prompt, id } : null
}

/**
 * The shell's answer to the push question `id`, or null for anything else: an answer to another question or to none, or
 * a token that is not text or is too long. Without `id`, for a shell that names no questions, any answer counts.
 */
export function parseNativePushAnswer(detail: unknown, id: string | undefined): NativePushAnswer | null {
  if (!detail || typeof detail !== 'object') return null
  const { status, token, id: answered } = detail as Record<string, unknown>
  if (id !== undefined && answered !== id) return null
  if (status === 'granted')
    return typeof token === 'string' && token.length > 0 && token.length <= MAX_PUSH_TOKEN_LENGTH ? { status, token } : null
  return status === 'denied' || status === 'undetermined' || status === 'unavailable' || status === 'failed' ? { status } : null
}

/**
 * What the shell tells the page about itself. `capabilities` stays a list of strings because a newer shell may name
 * capabilities this page has never heard of.
 */
export type NativeShell = { version: string; platform: NativePlatform; capabilities: readonly string[] }

const VERSION = /^\d+(?:\.\d+){0,3}$/
const CAPABILITY = /^[a-z][a-z-]{0,63}$/
/**
 * The commonest of the substrings for which posthog-js drops every event from a user agent. The contract test checks the
 * shipped capabilities against the installed SDK's whole list.
 */
const BOT_SUBSTRINGS = ['bot', 'crawl', 'spider', 'headless']

function writableCapability(capability: string) {
  return CAPABILITY.test(capability) && !BOT_SUBSTRINGS.some((substring) => capability.includes(substring))
}

/** The token the shell appends to its web view's user agent. */
export function nativeUserAgent(shell: NativeShell) {
  if (!VERSION.test(shell.version)) throw new Error(`Invalid native shell version: ${shell.version}`)
  const invalid = shell.capabilities.find((capability) => !writableCapability(capability))
  if (invalid !== undefined) throw new Error(`Invalid native capability: ${invalid}`)
  return `${NATIVE_USER_AGENT_PRODUCT}/${shell.version} (${[shell.platform, shell.capabilities.join(',')].join('; ')})`
}

const TOKEN = new RegExp(`(?:^|\\s)${NATIVE_USER_AGENT_PRODUCT}/(\\S+) \\(([a-z]+); ([a-z,-]*)\\)(?:\\s|$)`)

/** Reads the shell's token from a user agent; null for an ordinary browser or anything that is not a well-formed token. */
export function parseNativeUserAgent(userAgent: string | null | undefined): NativeShell | null {
  const match = userAgent ? TOKEN.exec(userAgent) : null
  if (!match) return null
  const [, version = '', platform = '', list = ''] = match
  if (!VERSION.test(version) || !NATIVE_PLATFORMS.includes(platform as NativePlatform)) return null
  const capabilities = list ? list.split(',') : []
  if (!capabilities.every((capability) => CAPABILITY.test(capability))) return null
  return { version, platform: platform as NativePlatform, capabilities }
}

const PLATFORM = new RegExp(`(?:^|\\s)${NATIVE_USER_AGENT_PRODUCT}/\\S* \\((${NATIVE_PLATFORMS.join('|')})[;)]`)

/**
 * The shell's platform from a user agent, or null for an ordinary browser. Unlike `parseNativeUserAgent` it ignores the
 * version and the capabilities, so store policy still sees the shell when a newer one writes a token this page cannot read.
 */
export function nativePlatformFromUserAgent(userAgent: string | null | undefined): NativePlatform | null {
  const platform = userAgent ? PLATFORM.exec(userAgent)?.[1] : undefined
  return NATIVE_PLATFORMS.find((known) => known === platform) ?? null
}
