// @vitest-environment happy-dom
import { act, createElement, forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeAuthCallback } from '../../src/contracts/nativeAuth.ts'
import { NATIVE_EVENTS } from '../../src/contracts/nativeBridge.ts'
import { APP_URL } from './navigation'
import { PENDING_AUTH_KEY, type PendingNativeAuth } from './nativeAuth'

/** The native modules the shell drives, faked so a test can play the web view, the auth session and the keychain. */
const native = vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true })
  return {
    store: new Map<string, string>(),
    webView: {
      props: {} as Record<string, (event: { nativeEvent: Record<string, unknown> }) => void> & { applicationNameForUserAgent?: string },
    },
    injectJavaScript: vi.fn<(script: string) => void>(),
    openAuthSessionAsync: vi.fn<(url: string, redirect: string) => Promise<{ type: string; url?: string }>>(),
    alert: vi.fn<(title: string, message?: string) => void>(),
    initialUrl: null as string | null,
  }
})

const passThrough = ({ children }: { children?: ReactNode }) => children ?? null

vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }))
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  digest: (algorithm: string, data: Uint8Array<ArrayBuffer>) => crypto.subtle.digest(algorithm, data),
}))
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => native.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void native.store.set(key, value),
  deleteItemAsync: async (key: string) => void native.store.delete(key),
}))
// Only a download reads expo-file-system, and no test here downloads.
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-notifications', () => ({
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
  AndroidImportance: { DEFAULT: 3 },
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  setNotificationHandler: () => undefined,
  addNotificationResponseReceivedListener: () => ({ remove() {} }),
  getLastNotificationResponse: () => null,
  clearLastNotificationResponse: () => undefined,
  getPermissionsAsync: async () => ({ status: 'undetermined', canAskAgain: true }),
}))
vi.mock('expo-status-bar', () => ({ StatusBar: () => null }))
vi.mock('expo-web-browser', () => ({ openAuthSessionAsync: native.openAuthSessionAsync, openBrowserAsync: vi.fn() }))
vi.mock('react-native', () => {
  class Value {
    interpolate() {
      return 0
    }
  }
  return {
    Alert: { alert: native.alert },
    BackHandler: { addEventListener: () => ({ remove() {} }) },
    Animated: { Value, View: passThrough, loop: () => ({ start() {}, stop() {} }), timing: () => ({}) },
    Easing: { bezier: () => () => 0 },
    Image: () => null,
    Linking: {
      getInitialURL: async () => native.initialUrl,
      addEventListener: () => ({ remove() {} }),
      openURL: vi.fn(),
    },
    Platform: { OS: 'ios' },
    Pressable: passThrough,
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: passThrough,
    View: passThrough,
    useColorScheme: () => 'light',
  }
})
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: passThrough,
  SafeAreaView: passThrough,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}))
vi.mock('react-native-webview', () => ({
  WebView: forwardRef((props: typeof native.webView.props, ref) => {
    useImperativeHandle(ref, () => ({ injectJavaScript: native.injectJavaScript, stopLoading() {} }))
    native.webView.props = props
    return null
  }),
}))

const { default: App } = await import('../App')

const ID = 'i'.repeat(32)
const TOKEN = 't'.repeat(43)
const request = { action: 'sign-in', provider: 'google', next: '/', requestSignUp: false }
let root: Root

/** Lets the shell's awaited keychain calls and its one-turn load confirmation run. */
async function settle() {
  for (let turn = 0; turn < 5; turn++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

async function loadPage(url: string) {
  act(() => {
    native.webView.props.onLoadStart?.({ nativeEvent: { url, loading: true, navigationType: 'other' } })
    native.webView.props.onLoad?.({ nativeEvent: { url } })
  })
  await settle()
}

async function askForProvider(from = APP_URL) {
  act(() => native.webView.props.onMessage?.({ nativeEvent: { url: from, data: JSON.stringify({ type: 'auth-session', ...request }) } }))
  await settle()
}

const stored = () => {
  const value = native.store.get(PENDING_AUTH_KEY)
  return value ? (JSON.parse(value) as PendingNativeAuth) : undefined
}
/** The system browser hands back the answer to whatever sign-in is stored. */
const answering = (answer: { id: string; token: string } | { error: string }) => async () => ({
  type: 'success',
  url: nativeAuthCallback(stored()!, answer),
})
const injected = () => native.injectJavaScript.mock.calls.map(([script]) => script)

beforeEach(async () => {
  native.store.clear()
  native.injectJavaScript.mockReset()
  native.openAuthSessionAsync.mockReset()
  native.alert.mockReset()
  native.initialUrl = null
})

afterEach(() => act(() => root.unmount()))

async function openShell() {
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(App)))
  await settle()
  await loadPage(APP_URL)
}

describe('the shell signing in with a provider', () => {
  it('tells the page it runs auth sessions', async () => {
    await openShell()
    expect(native.webView.props.applicationNameForUserAgent).toContain('auth-session')
  })

  it('opens the provider in the system browser, collects the answer, then spends it on the page it lands on', async () => {
    native.openAuthSessionAsync.mockImplementation(answering({ id: ID, token: TOKEN }))
    await openShell()

    await askForProvider()
    const [startUrl, redirect] = native.openAuthSessionAsync.mock.calls[0]!
    const start = new URL(startUrl)
    expect([start.pathname.endsWith('/native-auth'), start.searchParams.get('provider'), redirect]).toEqual([
      true,
      'google',
      'stlquest://native-auth',
    ])
    expect(start.searchParams.get('challenge')).toBe(stored()!.challenge)
    expect(stored()!.answer).toEqual({ id: ID, token: TOKEN, verifier: stored()!.verifier, next: '/' })
    expect(injected()).toEqual([expect.stringContaining('native-auth-token/exchange')])
    expect(injected()[0]).toContain(stored()!.verifier)

    // The board the sign-in lands on may have redirected, dropping the outcome from its address.
    await loadPage(APP_URL)
    expect([injected().length, injected()[1]]).toEqual([2, expect.stringContaining('native-auth-token/consume')])
    expect([stored(), native.alert.mock.calls]).toEqual([undefined, []])

    await loadPage(APP_URL)
    expect(injected()).toHaveLength(2)
  })

  it('drops a refused answer with an alert, and spends nothing', async () => {
    native.openAuthSessionAsync.mockImplementation(answering({ id: ID, token: TOKEN }))
    await openShell()
    await askForProvider()

    await loadPage(new URL(`sign-in?__native_auth_error=${ID}`, APP_URL).href)
    expect([injected().length, stored(), native.alert.mock.calls.length]).toEqual([1, undefined, 1])
  })

  it('leaves a sign-in the person cancelled without a word', async () => {
    native.openAuthSessionAsync.mockResolvedValue({ type: 'cancel' })
    await openShell()
    await askForProvider()
    expect([stored(), injected(), native.alert.mock.calls]).toEqual([undefined, [], []])
  })

  it('says nothing when the person declines at the provider, and alerts for any other refusal', async () => {
    native.openAuthSessionAsync.mockImplementationOnce(answering({ error: 'access_denied' }))
    native.openAuthSessionAsync.mockImplementationOnce(answering({ error: 'server_error' }))
    await openShell()

    await askForProvider()
    expect([stored(), native.alert.mock.calls.length]).toEqual([undefined, 0])
    await askForProvider()
    expect([stored(), native.alert.mock.calls.length, injected()]).toEqual([undefined, 1, []])
  })

  it('says the window could not open, and keeps no sign-in', async () => {
    native.openAuthSessionAsync.mockRejectedValue(new Error('no browser'))
    await openShell()
    await askForProvider()
    expect([stored(), native.alert.mock.calls[0]?.[0]]).toEqual([undefined, 'Could not open sign-in'])
  })

  it('still answers the page asking for push', async () => {
    await openShell()
    act(() =>
      native.webView.props.onMessage?.({ nativeEvent: { url: APP_URL, data: JSON.stringify({ type: 'push-token', prompt: false }) } }),
    )
    await settle()
    expect(injected()).toEqual([expect.stringContaining(NATIVE_EVENTS.push)])
    expect(native.openAuthSessionAsync).not.toHaveBeenCalled()
  })

  it('ignores a page outside the app asking for a provider', async () => {
    await openShell()
    await askForProvider('https://evil.example/')
    expect(native.openAuthSessionAsync).not.toHaveBeenCalled()
  })

  it.each<[string, () => void]>([
    ['the connection drops', () => native.webView.props.onError?.({ nativeEvent: {} })],
    [
      'a proxy answers 502',
      () => {
        const exchange = new URL('api/auth/native-auth-token/exchange', APP_URL).href
        native.webView.props.onLoadStart?.({ nativeEvent: { url: exchange, loading: true, navigationType: 'formSubmit' } })
        native.webView.props.onLoad?.({ nativeEvent: { url: exchange } })
        native.webView.props.onHttpError?.({ nativeEvent: { url: exchange, statusCode: 502 } })
      },
    ],
    [
      'the rate limit answers 429',
      () => {
        const exchange = new URL('api/auth/native-auth-token/exchange', APP_URL).href
        native.webView.props.onLoadStart?.({ nativeEvent: { url: exchange, loading: true, navigationType: 'formSubmit' } })
        native.webView.props.onHttpError?.({ nativeEvent: { url: exchange, statusCode: 429 } })
        native.webView.props.onLoad?.({ nativeEvent: { url: exchange } })
      },
    ],
  ])('posts the answer again after a retry when %s during the post, and spends nothing meanwhile', async (_, fail) => {
    native.openAuthSessionAsync.mockImplementation(answering({ id: ID, token: TOKEN }))
    await openShell()
    await askForProvider()

    act(fail)
    await settle()
    act(() => native.webView.props.onContentProcessDidTerminate?.({ nativeEvent: {} }))
    await loadPage(APP_URL)
    expect(injected()).toEqual([
      expect.stringContaining('native-auth-token/exchange'),
      expect.stringContaining('native-auth-token/exchange'),
    ])
    expect(stored()?.answer?.id).toBe(ID)
  })

  it('spends the answer once when the page it lands on fails, however the shell recovers', async () => {
    native.openAuthSessionAsync.mockImplementation(answering({ id: ID, token: TOKEN }))
    await openShell()
    await askForProvider()

    act(() => {
      native.webView.props.onLoadStart?.({ nativeEvent: { url: APP_URL, loading: true, navigationType: 'other' } })
      native.webView.props.onLoad?.({ nativeEvent: { url: APP_URL } })
      native.webView.props.onHttpError?.({ nativeEvent: { url: APP_URL, statusCode: 502 } })
    })
    await settle()
    act(() => native.webView.props.onContentProcessDidTerminate?.({ nativeEvent: {} }))
    await loadPage(APP_URL)
    expect(injected()).toEqual([
      expect.stringContaining('native-auth-token/exchange'),
      expect.stringContaining('native-auth-token/consume'),
    ])
  })

  it('collects an answer stored before the system stopped the app, once the page loads', async () => {
    const pending = { ...request, challenge: 'c'.repeat(43), verifier: 'v'.repeat(43), expiresAt: Date.now() + 60_000 }
    native.store.set(
      PENDING_AUTH_KEY,
      JSON.stringify({ ...pending, answer: { id: ID, token: TOKEN, verifier: pending.verifier, next: '/' } }),
    )
    await openShell()
    expect(injected()).toEqual([expect.stringContaining('native-auth-token/exchange')])
  })

  it('says nothing about an old answer Android hands over again on a later launch', async () => {
    native.initialUrl = nativeAuthCallback(
      { ...request, action: 'sign-in', provider: 'google', challenge: 'c'.repeat(43) },
      { id: ID, token: TOKEN },
    )
    await openShell()
    expect([native.alert.mock.calls, injected()]).toEqual([[], []])
  })
})
