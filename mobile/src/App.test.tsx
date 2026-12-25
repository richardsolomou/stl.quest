// @vitest-environment happy-dom
import { act, createElement, forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    /** Whether this phone has App Attest, read once when the shell loads, as the real module does. */
    appAttest: true,
    /** What the server is asked, by endpoint, and how it answers a start. */
    posted: [] as { path: string; body: Record<string, unknown> }[],
    startStatus: 200,
    files: new Set<string>(),
    downloadFileAsync:
      vi.fn<(url: string, directory: unknown, options: { signal: AbortSignal; onProgress: () => void }) => Promise<{ uri: string }>>(),
    share: vi.fn<(content: { url: string }) => Promise<unknown>>(),
  }
})

const passThrough = ({ children }: { children?: ReactNode }) => children ?? null

vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }))
vi.mock('expo', () => ({ requireOptionalNativeModule: () => null }))
vi.mock('@expo/app-integrity', () => ({
  get isSupported() {
    return native.appAttest
  },
  generateKeyAsync: async () => KEY_ID,
  attestKeyAsync: async () => 'attestation',
  generateAssertionAsync: async () => 'assertion',
}))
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
vi.mock('expo-file-system', () => ({
  Paths: { document: 'documents', cache: 'cache' },
  Directory: class {
    exists = true
    create() {}
    delete() {}
  },
  File: class {
    static downloadFileAsync = native.downloadFileAsync
    readonly uri: string
    constructor(...parts: string[]) {
      this.uri = parts.join('/')
    }
    get exists() {
      return native.files.has(this.uri)
    }
    create() {
      native.files.add(this.uri)
    }
  },
}))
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
    Platform: { OS: 'ios', Version: '18.2' },
    Pressable: passThrough,
    Share: { share: native.share },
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

const ID = 'i'.repeat(32)
const TOKEN = 't'.repeat(43)
const CODE = 'k'.repeat(43)
const KEY_ID = `${'K'.repeat(43)}=`
const PROVIDER_URL = 'https://accounts.google.com/o/oauth2/v2/auth?state=s'
const RETURN_URL = new URL('native-auth/return', APP_URL).href

/** The server's side of a start, which `src/server/nativeAuthToken.test.ts` runs for real against the shell's start code. */
vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
  const path = new URL(url).pathname.split('/').at(-1) ?? ''
  native.posted.push({ path, body: JSON.parse(init.body as string) as Record<string, unknown> })
  if (path === 'nonce') return Response.json({ nonce: 'n'.repeat(43) })
  if (path === 'key') return Response.json({ ok: true })
  if (path !== 'start') return Response.json({ message: 'not_found' }, { status: 404 })
  if (native.startStatus !== 200) return Response.json({ message: 'app_not_proven' }, { status: native.startStatus })
  return Response.json({ url: PROVIDER_URL, id: ID, token: TOKEN })
})

let App = (await import('../App')).default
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
/** An answer the shell stored before the system stopped it, which it collects once it opens again. */
function storeAnswer({ installed = true } = {}) {
  if (installed) native.files.add('documents/stlquest-install')
  const pending = { ...request, challenge: 'c'.repeat(43), verifier: 'v'.repeat(43), expiresAt: Date.now() + 60_000 }
  native.store.set(
    PENDING_AUTH_KEY,
    JSON.stringify({ ...pending, answer: { id: ID, token: TOKEN, code: 'k'.repeat(43), verifier: pending.verifier, next: '/' } }),
  )
}
const injected = () => native.injectJavaScript.mock.calls.map(([script]) => script)

beforeEach(async () => {
  native.posted = []
  native.startStatus = 200
  native.files.clear()
  native.store.clear()
  native.injectJavaScript.mockReset()
  native.openAuthSessionAsync.mockReset()
  native.alert.mockReset()
  native.initialUrl = null
  native.downloadFileAsync.mockReset()
  native.share.mockReset()
  native.share.mockResolvedValue({})
})

afterEach(() => act(() => root.unmount()))

async function openShell() {
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(App)))
  await settle()
  await loadPage(APP_URL)
}

describe('the shell signing in with a provider', () => {
  it('tells the page it signs in with providers on a phone that can prove it', async () => {
    await openShell()
    expect(native.webView.props.applicationNameForUserAgent).toContain('verified-auth-session')
  })

  it('proves the start, opens the provider on the verified return, and collects the answer the return carries', async () => {
    native.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: `${RETURN_URL}?attempt=${ID}&code=${CODE}` })
    await openShell()

    await askForProvider()

    expect(native.posted.find(({ path }) => path === 'start')?.body).toMatchObject({ ...request, platform: 'ios', keyId: KEY_ID })
    expect(native.openAuthSessionAsync.mock.calls).toEqual([[PROVIDER_URL, RETURN_URL, { preferUniversalLinks: true }]])
    expect(stored()?.answer).toEqual({ id: ID, token: TOKEN, code: CODE, verifier: stored()?.verifier, next: '/' })
    expect(native.files).toEqual(new Set(['documents/stlquest-install']))
    expect(injected()).toEqual([expect.stringContaining('native-auth-token/exchange')])
    expect(injected()[0]).toContain(CODE)

    await loadPage(APP_URL)
    expect([injected()[1], stored(), native.alert.mock.calls]).toEqual([
      expect.stringContaining('native-auth-token/consume'),
      undefined,
      [],
    ])
  })

  it('opens one sign-in at a time', async () => {
    let close: (result: { type: string }) => void = () => {}
    native.openAuthSessionAsync.mockReturnValue(new Promise((resolve) => (close = resolve)))
    await openShell()

    await askForProvider()
    await askForProvider()
    expect(native.openAuthSessionAsync).toHaveBeenCalledTimes(1)

    close({ type: 'cancel' })
    await settle()
    await askForProvider()
    expect(native.openAuthSessionAsync).toHaveBeenCalledTimes(2)
  })

  it('says nothing when the person closes the sign-in or cancels at the provider', async () => {
    native.openAuthSessionAsync.mockResolvedValueOnce({ type: 'cancel' })
    native.openAuthSessionAsync.mockResolvedValueOnce({ type: 'success', url: `${RETURN_URL}?attempt=${ID}&error=access_denied` })
    await openShell()

    await askForProvider()
    await askForProvider()
    expect([native.alert.mock.calls, stored(), injected()]).toEqual([[], undefined, []])
  })

  it('tells the person when the provider refused the sign-in', async () => {
    native.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: `${RETURN_URL}?attempt=${ID}&error=email_not_found` })
    await openShell()

    await askForProvider()
    expect([native.alert.mock.calls, stored(), injected()]).toEqual([
      [['Sign-in did not finish', 'Return to STL Quest and try again.']],
      undefined,
      [],
    ])
  })

  it('offers password sign-in when the server will not let this app start one', async () => {
    native.startStatus = 403
    await openShell()

    await askForProvider()
    expect(native.openAuthSessionAsync).not.toHaveBeenCalled()
    expect(native.alert.mock.calls).toEqual([
      ['Could not open sign-in', 'STL Quest could not verify this app for sign-in. Try again, or sign in with your password.'],
    ])
  })

  it('opens no sign-in for a page outside the app', async () => {
    await openShell()
    await askForProvider('https://evil.example/')
    expect([native.posted, native.openAuthSessionAsync.mock.calls, stored(), injected()]).toEqual([[], [], undefined, []])
  })

  it("downloads a file the page asks for, but only from the app's own pages and server", async () => {
    native.downloadFileAsync.mockResolvedValue({ uri: 'cache/benchy.stl' })
    await openShell()
    const ask = async (url: string, from = APP_URL) => {
      act(() => native.webView.props.onMessage?.({ nativeEvent: { url: from, data: JSON.stringify({ type: 'download', url }) } }))
      await settle()
    }
    const file = new URL('api/files/r1', APP_URL).href

    await ask(file)
    await ask(file, 'https://example.com/')
    await ask('https://example.com/file.stl')

    expect(native.downloadFileAsync.mock.calls.map(([url]) => url)).toEqual([file])
  })

  it('offers no provider and opens no sign-in on a phone without App Attest', async () => {
    native.appAttest = false
    vi.resetModules()
    App = (await import('../App')).default
    try {
      await openShell()
      await askForProvider()
      expect(native.webView.props.applicationNameForUserAgent).not.toContain('verified-auth-session')
      expect([native.posted, native.openAuthSessionAsync.mock.calls]).toEqual([[], []])
    } finally {
      native.appAttest = true
      vi.resetModules()
      App = (await import('../App')).default
    }
  })

  it('collects a stored answer, then spends it on the page it lands on', async () => {
    storeAnswer()
    await openShell()
    expect(injected()).toEqual([expect.stringContaining('native-auth-token/exchange')])
    expect(injected()[0]).toContain('v'.repeat(43))

    // The board the sign-in lands on may have redirected, dropping the outcome from its address.
    await loadPage(APP_URL)
    expect([injected().length, injected()[1]]).toEqual([2, expect.stringContaining('native-auth-token/consume')])
    expect([stored(), native.alert.mock.calls]).toEqual([undefined, []])

    await loadPage(APP_URL)
    expect(injected()).toHaveLength(2)
  })

  it('drops an answer an earlier install left in the Keychain, which outlives uninstalling on iOS', async () => {
    storeAnswer({ installed: false })
    await openShell()

    expect([injected(), stored(), native.alert.mock.calls]).toEqual([[], undefined, []])
  })

  it('drops a refused answer with an alert, and spends nothing', async () => {
    storeAnswer()
    await openShell()

    await loadPage(new URL(`sign-in?__native_auth_error=${ID}`, APP_URL).href)
    expect([injected().length, stored(), native.alert.mock.calls.length]).toEqual([1, undefined, 1])
  })

  it('still answers the page asking for push', async () => {
    await openShell()
    act(() =>
      native.webView.props.onMessage?.({ nativeEvent: { url: APP_URL, data: JSON.stringify({ type: 'push-token', prompt: false }) } }),
    )
    await settle()
    expect(injected()).toEqual([expect.stringContaining(NATIVE_EVENTS.push)])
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
    storeAnswer()
    await openShell()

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
    storeAnswer()
    await openShell()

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

  it('takes no answer from the custom scheme any app on the phone could claim', async () => {
    native.store.set(
      PENDING_AUTH_KEY,
      JSON.stringify({ ...request, challenge: 'c'.repeat(43), verifier: 'v'.repeat(43), expiresAt: Date.now() + 60_000 }),
    )
    native.initialUrl = `stlquest://native-auth?${new URLSearchParams({ ...request, requestSignUp: 'false', challenge: 'c'.repeat(43), id: ID, token: TOKEN })}`
    await openShell()
    expect([native.alert.mock.calls, injected(), stored()?.answer]).toEqual([[], [], undefined])
  })
})
