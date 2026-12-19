/**
 * The contract between the web application and the native iOS and Android shells in `mobile/`.
 *
 * The shell names itself in its web view's user agent: `STLQuestNative/<version> (<platform>; <capability>,<capability>)`.
 * Both platforms set the user agent natively when they create the web view, so the page reads it from the very first
 * script, and every request the page makes carries it. The page checks one capability at a time and never a version, so it
 * keeps working in an ordinary browser and in an older shell that lacks a capability.
 *
 * A feature that needs the shell adds its capability name to `NATIVE_CAPABILITIES` and its message types to `NativeMessage`
 * in its own pull request.
 */

/** The product token the shell adds to its web view's user agent. */
export const NATIVE_USER_AGENT_PRODUCT = 'STLQuestNative'

export const NATIVE_PLATFORMS = ['ios', 'android'] as const

export type NativePlatform = (typeof NATIVE_PLATFORMS)[number]

/** Where the page runs, as telemetry's anonymous `app_platform` property reports it. */
export type AppPlatform = NativePlatform | 'web'

/** What a shell can do for the page. No capability has shipped yet. */
export const NATIVE_CAPABILITIES = [] as const

export type NativeCapability = (typeof NATIVE_CAPABILITIES)[number]

/** A message the page posts to the shell; each capability adds its own. */
export type NativeMessage = never

/**
 * What the shell tells the page about itself. `capabilities` stays a list of strings because a newer shell may name
 * capabilities this page has never heard of.
 */
export type NativeShell = { version: string; platform: NativePlatform; capabilities: readonly string[] }

const VERSION = /^\d+(?:\.\d+){0,3}$/
const CAPABILITY = /^[a-z][a-z-]{0,63}$/

/** The token the shell appends to its web view's user agent. */
export function nativeUserAgent(shell: NativeShell) {
  if (!VERSION.test(shell.version)) throw new Error(`Invalid native shell version: ${shell.version}`)
  const invalid = shell.capabilities.find((capability) => !CAPABILITY.test(capability))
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
