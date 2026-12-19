/**
 * The contract between the web application and the native iOS and Android shells in `mobile/`.
 *
 * The shell names itself in its web view's user agent: `STLQuestNative/<version> (<platform>; <capability>,<capability>)`.
 * Both platforms set the user agent natively when they create the web view, so the page reads it from the very first
 * script, and every request the page makes carries it. The page checks one capability at a time and never a version, so it
 * keeps working in an ordinary browser and in an older shell that lacks a capability.
 *
 * Store policy keys on the platform alone. Anything an app store rules on, such as hiding purchases and purchase links,
 * asks `isNativeShell()` in `src/client/nativeBridge.ts`, never `supportsNative`. The platform is in every shell's token,
 * old or new, and `nativePlatformFromUserAgent` reads it even from a token this page cannot otherwise parse, so the policy
 * fails closed in every shell version.
 *
 * A feature that needs the shell adds its capability name to `NATIVE_CAPABILITIES` and its message types to `NativeMessage`
 * in its own pull request. Capability names are fixed at build time: the same list for every user, never per-user state,
 * because they travel in the user agent of every request. The first pull request that ships a capability also gives the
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
 * - `auth-session`: signs in to or links a provider in the system browser, since providers refuse an embedded web view.
 */
export const NATIVE_CAPABILITIES = ['auth-session'] as const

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
export type NativeMessage = NativeAuthSessionMessage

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
