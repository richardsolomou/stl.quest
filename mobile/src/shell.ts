import { NATIVE_PLATFORMS, nativeUserAgent, type NativeCapability, type NativePlatform } from '../../src/contracts/nativeBridge.ts'

/**
 * What this build of the shell can do for the page; each capability's pull request adds its name. The web view's
 * `onMessage` handler gives the page the `window.ReactNativeWebView` it posts to.
 */
export const SHELL_CAPABILITIES: readonly NativeCapability[] = ['auth-session', 'auth-session-apple', 'push', 'push-question-ids']

/** The token this shell appends to its web view's user agent, which tells the page where it runs and what it can ask for. */
export function shellUserAgent(platform: string, version: string) {
  if (!NATIVE_PLATFORMS.includes(platform as NativePlatform)) throw new Error(`The STL Quest app does not run on ${platform}.`)
  return nativeUserAgent({ version, platform: platform as NativePlatform, capabilities: SHELL_CAPABILITIES })
}
