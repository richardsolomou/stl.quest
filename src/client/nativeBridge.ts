import {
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

/** Where this page runs: the shell's platform, or `web` in an ordinary browser. */
export function appPlatform(): AppPlatform {
  return nativeShell()?.platform ?? 'web'
}

/**
 * Whether the shell around this page can do `capability`. False in an ordinary browser, even one whose user agent claims
 * the shell, because only the shell has the message channel.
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
