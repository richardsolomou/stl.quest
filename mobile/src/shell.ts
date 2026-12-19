import { NATIVE_PLATFORMS, nativeUserAgent, type NativeCapability, type NativePlatform } from '../../src/contracts/nativeBridge.ts'

/**
 * What this build of the shell can do for the page; each capability's pull request adds its name. The first one also gives
 * the web view an `onMessage` handler, without which the page has no `window.ReactNativeWebView` to post to.
 */
export const SHELL_CAPABILITIES: readonly NativeCapability[] = ['push']

/** The token this shell appends to its web view's user agent, which tells the page where it runs and what it can ask for. */
export function shellUserAgent(platform: string, version: string) {
  if (!NATIVE_PLATFORMS.includes(platform as NativePlatform)) throw new Error(`The STL Quest app does not run on ${platform}.`)
  return nativeUserAgent({ version, platform: platform as NativePlatform, capabilities: SHELL_CAPABILITIES })
}
