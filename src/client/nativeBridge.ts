import {
  NATIVE_EVENTS,
  nativePlatformFromUserAgent,
  parseNativePushAnswer,
  parseNativeUserAgent,
  type AppPlatform,
  type NativeCapability,
  type NativeMessage,
  type NativePushAnswer,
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

/**
 * Asks the shell for this device's push token, showing the system prompt only when `prompt` says so. Null in a browser or a
 * shell without `push`, and when no answer comes in time: a prompt waits on a person, a silent check only on the system.
 */
export function requestNativePush(prompt: boolean, timeoutMs = prompt ? 120_000 : 10_000): Promise<NativePushAnswer | null> {
  if (!supportsNative('push')) return Promise.resolve(null)
  const id = pushQuestionId()
  return new Promise((resolve) => {
    const finish = (answer: NativePushAnswer | null) => {
      clearTimeout(timer)
      window.removeEventListener(NATIVE_EVENTS.push, listener)
      resolve(answer)
    }
    const listener = (event: Event) => {
      const answer = parseNativePushAnswer((event as CustomEvent<unknown>).detail, id)
      if (answer) finish(answer)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    window.addEventListener(NATIVE_EVENTS.push, listener)
    postNative('push', { type: 'push-token', prompt, id })
  })
}

/** A fresh id for one push question. `getRandomValues` works on the plain-HTTP pages a development shell loads. */
function pushQuestionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
