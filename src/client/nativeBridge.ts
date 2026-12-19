import {
  nativePlatformFromUserAgent,
  parseNativeUserAgent,
  type AppPlatform,
  type NativeCapability,
  type NativeMessage,
  type NativeShell,
} from '../contracts/nativeBridge'

declare global {
  interface Window {
    /** react-native-webview's message channel; present only inside the native shell. */
    ReactNativeWebView?: { postMessage(message: string): void }
  }
}

/** The shell around this page, or null in an ordinary browser and during server rendering. */
function nativeShell(): NativeShell | null {
  return typeof navigator === 'undefined' ? null : parseNativeUserAgent(navigator.userAgent)
}

function nativePlatform() {
  return typeof navigator === 'undefined' ? null : nativePlatformFromUserAgent(navigator.userAgent)
}

/** Where this page runs: the shell's platform, or `web` in an ordinary browser. */
export function appPlatform(): AppPlatform {
  return nativePlatform() ?? 'web'
}

/**
 * Whether this page runs inside the native app, for store policy such as hiding purchases and purchase links. It reads
 * only the platform in the user agent, never a capability or the message channel, so every shell version counts, even one
 * whose token this page cannot otherwise read. False during server rendering, so decide after hydration.
 */
export function isNativeShell() {
  return nativePlatform() !== null
}

/**
 * Whether the shell around this page can do `capability`. False in an ordinary browser, even one whose user agent claims
 * the shell, because only the shell has the message channel. Never use it for store policy; use `isNativeShell`.
 */
export function supportsNative(capability: NativeCapability) {
  return typeof window !== 'undefined' && Boolean(window.ReactNativeWebView) && Boolean(nativeShell()?.capabilities.includes(capability))
}

/** Posts `message` to a shell that announced `capability`; false when the caller should fall back to the web. */
export function postNative(capability: NativeCapability, message: NativeMessage) {
  if (!supportsNative(capability) || !window.ReactNativeWebView) return false
  window.ReactNativeWebView.postMessage(JSON.stringify(message))
  return true
}
