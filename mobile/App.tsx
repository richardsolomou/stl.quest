import { nativeApplicationVersion } from 'expo-application'
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import { StatusBar } from 'expo-status-bar'
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Animated,
  BackHandler,
  Easing,
  Image,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native'
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView, type WebViewProps } from 'react-native-webview'
import packageMetadata from './package.json'
import { NATIVE_AUTH_CALLBACK } from '../src/contracts/nativeAuth.ts'
import {
  appShellRenderChanged,
  authReceived,
  authSettled,
  backPressAction,
  confirmWebLoadSucceeded,
  documentBeforeLoadStart,
  drainAppShell,
  initialAppShellState,
  isHistoryOnlyStart,
  navigationRequested,
  webDownloadStarted,
  webLoadFailed,
  webLoadFinished,
  webNavigationChanged,
  webNavigationStarted,
  webViewRemounted,
  type AppShellCommand,
  type AppShellState,
  type DocumentSnapshot,
} from './src/appShellState'
import { listenForAppLinks } from './src/appLinkListener'
import {
  applicationNavigationScript,
  classifyNavigation,
  externalOpenStrategies,
  isServerFailure,
  leftTheApp,
  nativeDownloadUrl,
  requestDecision,
} from './src/navigation'
import { tapOnce } from './src/notifications'
import { answerPushMessage, openTappedNotices, showNoticesInTheForeground } from './src/pushDevice'
import { shareDownload } from './src/downloads'
import { oneAtATime } from './src/oneAtATime'
import {
  isNativeAuthCallback,
  isNativeAuthExchange,
  nativeAuthConsumeScript,
  nativeAuthExchangeScript,
  nativeAuthLanding,
  nativeAuthStartUrl,
  parseAuthSessionMessage,
  parsePendingNativeAuth,
  pendingNativeAuth,
  PENDING_AUTH_KEY,
  readNativeAuthCallback,
  type AuthSessionRequest,
  type NativeAuthAnswer,
  type PendingNativeAuth,
} from './src/nativeAuth'
import { shellUserAgent } from './src/shell'

/** The web application's `--background` in each theme, so the safe areas continue its header and the splash hands over to it. */
const COLORS = {
  light: { background: '#dcdfdd', foreground: '#17181a', muted: '#4a4f53', primary: '#cf3119', onPrimary: '#ffffff' },
  dark: { background: '#131517', foreground: '#ecebe5', muted: '#a2a8ad', primary: '#ff6447', onPrimary: '#131517' },
} as const

type Colors = (typeof COLORS)[keyof typeof COLORS]

const USER_AGENT = shellUserAgent(Platform.OS, nativeApplicationVersion ?? packageMetadata.version)
// Only iOS turns 'normal' into a number; Android's web view declares the prop numeric and crashes on launch given the word.
const WEB_DECELERATION = Platform.OS === 'ios' ? 'normal' : undefined
/** The splash image's width in `app.json`, so the opening screen holds it still as the splash hands over. */
const SPLASH_MARK = 160
const PROGRESS_WIDTH = 96

showNoticesInTheForeground()

async function openExternal(url: string) {
  for (const strategy of externalOpenStrategies(url)) {
    try {
      if (strategy === 'system') await Linking.openURL(url)
      else await WebBrowser.openBrowserAsync(url)
      return
    } catch {
      // Try the next way to open it.
    }
  }
  Alert.alert('Could not open link', 'No application on this device can open that link.')
}

const sha256 = async (value: string) =>
  new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(value)))
const storedSignIn = async () => parsePendingNativeAuth(await SecureStore.getItemAsync(PENDING_AUTH_KEY))
const forgetSignIn = () => SecureStore.deleteItemAsync(PENDING_AUTH_KEY).catch(() => undefined)

function signInDidNotFinish(error: string) {
  // Cancelling at the provider is the person's own choice, so it needs no message.
  if (error !== 'access_denied') Alert.alert('Sign-in did not finish', 'Return to STL Quest and try again.')
}

/** One download at a time: a second tap while one runs would open a second share sheet, which iOS refuses. */
const downloadFile = oneAtATime(async (url: string) => {
  const download = nativeDownloadUrl(url)
  if (!download) return openExternal(url)
  try {
    await shareDownload(download)
  } catch {
    Alert.alert('Could not download', 'The file could not be saved. Try again.')
  }
})

function LoadingView({ colors }: { colors: Colors }) {
  const insets = useSafeAreaInsets()
  const [sweep] = useState(() => new Animated.Value(0))
  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(sweep, { toValue: 1, duration: 1100, easing: Easing.bezier(0.45, 0, 0.55, 1), useNativeDriver: true }),
    )
    animation.start()
    return () => animation.stop()
  }, [sweep])
  const translateX = sweep.interpolate({ inputRange: [0, 1], outputRange: [-PROGRESS_WIDTH / 3, PROGRESS_WIDTH] })

  // Centre the mark on the whole screen, not the safe area, so it holds still as the splash screen hands over.
  return (
    <View
      accessibilityLabel="Opening STL Quest"
      accessibilityRole="progressbar"
      style={[styles.state, { backgroundColor: colors.background, top: -insets.top, bottom: -insets.bottom }]}
    >
      <View>
        <Image source={require('./assets/splash-icon.png')} style={styles.mark} />
        <View style={styles.progressBlock}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressRunner, { backgroundColor: colors.muted }]} />
            <Animated.View style={[styles.progressBar, { backgroundColor: colors.primary, transform: [{ translateX }] }]} />
          </View>
          <Text style={[styles.loading, { color: colors.muted }]}>Opening STL Quest</Text>
        </View>
      </View>
    </View>
  )
}

function ErrorView({ colors, retry }: { colors: Colors; retry: () => void }) {
  return (
    <View style={[styles.state, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.foreground }]}>STL Quest could not load</Text>
      <Text style={[styles.explanation, { color: colors.muted }]}>Check your connection and try again.</Text>
      <Pressable
        accessibilityRole="button"
        onPress={retry}
        style={({ pressed }) => [styles.button, { backgroundColor: colors.primary }, pressed && styles.buttonPressed]}
      >
        <Text style={[styles.buttonText, { color: colors.onPrimary }]}>Try again</Text>
      </Pressable>
    </View>
  )
}

function AppShell() {
  const colors = COLORS[useColorScheme() === 'dark' ? 'dark' : 'light']
  // react-native-webview 14 defaults its props generic to undefined, which types every prop as never (react-native-webview#3977).
  const webView = useRef<WebView<object>>(null)
  const shellRef = useRef(initialAppShellState())
  const [rendered, setRendered] = useState(shellRef.current)
  /** The address the web view last reported, to tell a same-document load start from a new document. */
  const mainFrameUrl = useRef<string | null>(null)
  /** Whether the web view has a page to go back to, so Android Back stays in the app until the first page. */
  const canGoBack = useRef(false)
  /** The document on screen before the load starts since the last finish, which a download's load start goes back to. */
  const beforeLoadStart = useRef<DocumentSnapshot | null>(null)
  const loadGeneration = useRef(0)
  const loadDrainTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const authSessionOpen = useRef(false)
  /** The answer the web view is collecting, until the page it lands on says how that went. */
  const collecting = useRef<NativeAuthAnswer | null>(null)
  /** The last answer the system browser handed over, which Android can hand over twice. */
  const lastCallback = useRef<string | null>(null)

  const commit = useCallback((state: AppShellState) => {
    const shouldRender = appShellRenderChanged(shellRef.current, state)
    shellRef.current = state
    if (shouldRender) setRendered(state)
  }, [])

  const deliver = useCallback((command: AppShellCommand) => {
    if (command.kind === 'auth') collecting.current = command.answer
    const script = command.kind === 'auth' ? nativeAuthExchangeScript(command.answer) : applicationNavigationScript(command.url)
    if (script) webView.current?.injectJavaScript(script)
  }, [])

  const commitAndDrain = useCallback(
    (state: AppShellState) => {
      const drained = drainAppShell(state)
      commit(drained.state)
      if (drained.command) deliver(drained.command)
    },
    [commit, deliver],
  )

  /** Takes the system browser's answer, stored first, so a shell the system stops before the web view collects it resumes. */
  const receiveCallback = useCallback(
    async (url: string, known?: PendingNativeAuth) => {
      if (url === lastCallback.current) return
      lastCallback.current = url
      const pending = known ?? (await storedSignIn())
      if (pending?.answer) return commitAndDrain(authReceived(shellRef.current, pending.answer))
      const read = readNativeAuthCallback(url, pending)
      if (read.kind === 'ignored') return
      if (read.kind === 'refused') {
        await forgetSignIn()
        return signInDidNotFinish(read.error)
      }
      await SecureStore.setItemAsync(PENDING_AUTH_KEY, JSON.stringify(read.pending))
      if (read.pending.answer) commitAndDrain(authReceived(shellRef.current, read.pending.answer))
    },
    [commitAndDrain],
  )

  /** Runs a provider's sign-in in the system browser, since providers refuse an embedded web view. */
  const openAuthSession = async (request: AuthSessionRequest) => {
    if (authSessionOpen.current) return
    authSessionOpen.current = true
    try {
      const pending = await pendingNativeAuth(request, Crypto.getRandomBytes, sha256)
      await SecureStore.setItemAsync(PENDING_AUTH_KEY, JSON.stringify(pending))
      const result = await WebBrowser.openAuthSessionAsync(nativeAuthStartUrl(pending), NATIVE_AUTH_CALLBACK)
      if (result.type === 'success') await receiveCallback(result.url, pending)
      else await forgetSignIn()
    } catch {
      await forgetSignIn()
      Alert.alert('Could not open sign-in', 'The secure sign-in window could not be opened. Try again.')
    } finally {
      authSessionOpen.current = false
    }
  }

  /** Settles an answer on the first page that loads after its form post: spends it, or says the server refused it. */
  const settleCollecting = (url: string) => {
    const answer = collecting.current
    if (!answer || isNativeAuthExchange(url)) return
    collecting.current = null
    commit(authSettled(shellRef.current, answer.id))
    void forgetSignIn()
    if (nativeAuthLanding(url, answer) === 'collected') webView.current?.injectJavaScript(nativeAuthConsumeScript(answer))
    else signInDidNotFinish('authentication_failed')
  }

  // An answer arrives with the app opening, while it runs, or was stored before the system stopped the app.
  useEffect(() => {
    let active = true
    void Promise.all([Linking.getInitialURL(), storedSignIn()])
      .then(([initial, pending]) => {
        if (!active) return
        if (initial && isNativeAuthCallback(initial)) return receiveCallback(initial, pending ?? undefined)
        if (pending?.answer) commitAndDrain(authReceived(shellRef.current, pending.answer))
      })
      .catch(() => signInDidNotFinish('authentication_failed'))
    const subscription = Linking.addEventListener('url', ({ url }) => {
      if (isNativeAuthCallback(url)) void receiveCallback(url).catch(() => signInDidNotFinish('authentication_failed'))
    })
    return () => {
      active = false
      subscription.remove()
    }
  }, [commitAndDrain, receiveCallback])

  const cancelScheduledDrain = useCallback(() => {
    loadGeneration.current += 1
    if (loadDrainTimer.current !== null) clearTimeout(loadDrainTimer.current)
    loadDrainTimer.current = null
  }, [])
  useEffect(() => cancelScheduledDrain, [cancelScheduledDrain])

  /** Commits a state whose web view starts over, such as after a crash or at a launch link. */
  const startOver = useCallback(
    (state: AppShellState) => {
      cancelScheduledDrain()
      // A fresh web view has reported nothing yet, so its first load start always counts as a new document.
      mainFrameUrl.current = null
      canGoBack.current = false
      beforeLoadStart.current = null
      // An answer still collecting never reached a page that settles it, so the fresh web view posts it again.
      const uncollected = collecting.current
      collecting.current = null
      commit(uncollected ? authReceived(state, uncollected) : state)
    },
    [cancelScheduledDrain, commit],
  )

  // A verified link opens the app at its page: the link that launched it, or one tapped while it runs.
  useEffect(
    () => listenForAppLinks(Linking, { current: () => shellRef.current, startOver, navigate: commitAndDrain }),
    [commitAndDrain, startOver],
  )

  // A load finishes before the web view reports an error for the same document, so readiness waits one turn for it.
  const finishWebLoad = (url: string) => {
    cancelScheduledDrain()
    commit(webLoadFinished(shellRef.current, url))
    const generation = loadGeneration.current
    loadDrainTimer.current = setTimeout(() => {
      if (generation !== loadGeneration.current) return
      loadDrainTimer.current = null
      commitAndDrain(confirmWebLoadSucceeded(shellRef.current))
    }, 0)
  }

  const failWebLoad = () => {
    cancelScheduledDrain()
    commit(webLoadFailed(shellRef.current))
  }

  const remount = () => startOver(webViewRemounted(shellRef.current))

  // A tapped notice opens its page inside the app, once, whether its tap started the app or reached it while open.
  const [openOnce] = useState(tapOnce)
  useEffect(
    () => openTappedNotices(openOnce, (url) => commitAndDrain(navigationRequested(shellRef.current, url))),
    [commitAndDrain, openOnce],
  )

  const openWindow = (url: string) => {
    const decision = classifyNavigation(url)
    // The application is one screen: a second window would stack a separate web context over the one already open.
    if (decision.kind === 'internal') commitAndDrain(navigationRequested(shellRef.current, decision.url))
    if (decision.kind === 'external') void openExternal(decision.url)
  }

  // Back leaves the app only from its first page or the error screen.
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (backPressAction(shellRef.current, canGoBack.current) === 'system') return false
      webView.current?.goBack()
      return true
    })
    return () => back.remove()
  }, [])

  return (
    <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={[styles.safeArea, { backgroundColor: colors.background }]}>
      {/* oxlint-disable-next-line react/style-prop-object -- Expo's style prop selects a color scheme. */}
      <StatusBar style="auto" />
      <WebView<object>
        key={rendered.renderKey}
        ref={webView}
        {...WEB_VIEW_PROPS}
        source={{ uri: rendered.sourceUrl }}
        style={[styles.webView, { backgroundColor: colors.background }]}
        containerStyle={{ backgroundColor: colors.background }}
        startInLoadingState
        renderLoading={() => <LoadingView colors={colors} />}
        renderError={() => <ErrorView colors={colors} retry={remount} />}
        onLoadStart={({ nativeEvent }) => {
          // A page outside the app that got past the request check is stopped, and the app reopens where it was.
          if (leftTheApp(nativeEvent.url)) {
            webView.current?.stopLoading()
            return remount()
          }
          const start = {
            platform: Platform.OS,
            loading: nativeEvent.loading,
            url: nativeEvent.url,
            previousUrl: mainFrameUrl.current,
            navigationType: nativeEvent.navigationType,
          }
          mainFrameUrl.current = nativeEvent.url
          // A history change has no load finish to wait for, so it must not cancel the one a loading page has scheduled.
          if (isHistoryOnlyStart(start)) return commit(webNavigationChanged(shellRef.current, start.url))
          beforeLoadStart.current = documentBeforeLoadStart(beforeLoadStart.current, shellRef.current, start.previousUrl)
          cancelScheduledDrain()
          commit(webNavigationStarted(shellRef.current))
        }}
        onLoad={({ nativeEvent }) => {
          beforeLoadStart.current = null
          mainFrameUrl.current = nativeEvent.url
          settleCollecting(nativeEvent.url)
          finishWebLoad(nativeEvent.url)
        }}
        onMessage={({ nativeEvent }) => {
          // Only the app's own pages may ask, never a page outside it that the web view happens to show.
          if (classifyNavigation(nativeEvent.url).kind !== 'internal') return
          const request = parseAuthSessionMessage(nativeEvent.data)
          if (request) return void openAuthSession(request)
          answerPushMessage(nativeEvent.url, nativeEvent.data, (script) => webView.current?.injectJavaScript(script))
        }}
        onError={failWebLoad}
        onHttpError={({ nativeEvent }) => {
          if (isServerFailure(nativeEvent.statusCode)) failWebLoad()
        }}
        onContentProcessDidTerminate={remount}
        onRenderProcessGone={remount}
        onNavigationStateChange={({ url, canGoBack: back }) => {
          mainFrameUrl.current = url
          canGoBack.current = back
          commit(webNavigationChanged(shellRef.current, url))
        }}
        onShouldStartLoadWithRequest={(request) => {
          const decision = requestDecision(request)
          if (decision.kind === 'external') void openExternal(decision.url)
          return decision.kind === 'internal' || decision.kind === 'frame'
        }}
        onOpenWindow={({ nativeEvent }) => openWindow(nativeEvent.targetUrl)}
        onFileDownload={({ nativeEvent }) => {
          // Only a download that cut a load start short has one to undo; a finish or remount clears it.
          const before = beforeLoadStart.current
          beforeLoadStart.current = null
          if (before) {
            mainFrameUrl.current = before.url
            commitAndDrain(webDownloadStarted(shellRef.current, before.state))
          }
          void downloadFile(nativeEvent.downloadUrl)
        }}
      />
      {rendered.loadFailed && <ErrorView colors={colors} retry={remount} />}
    </SafeAreaView>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppShell />
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  webView: { flex: 1 },
  state: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 32,
  },
  title: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  explanation: { fontSize: 15, lineHeight: 22, textAlign: 'center' },
  mark: { width: SPLASH_MARK, height: SPLASH_MARK },
  progressBlock: { position: 'absolute', top: SPLASH_MARK + 40, left: 0, right: 0, alignItems: 'center', gap: 14 },
  progressTrack: { width: PROGRESS_WIDTH, height: 3, borderRadius: 1.5, overflow: 'hidden' },
  progressRunner: { position: 'absolute', top: 1, left: 0, right: 0, height: 1, opacity: 0.4 },
  progressBar: { width: PROGRESS_WIDTH / 3, height: 3, borderRadius: 1.5 },
  loading: { fontSize: 14, fontWeight: '500' },
  button: { minHeight: 44, justifyContent: 'center', marginTop: 8, paddingHorizontal: 20, borderRadius: 9 },
  buttonPressed: { opacity: 0.8 },
  buttonText: { fontSize: 15, fontWeight: '700' },
})

const WEB_VIEW_PROPS = {
  originWhitelist: ['*'],
  applicationNameForUserAgent: USER_AGENT,
  sharedCookiesEnabled: true,
  thirdPartyCookiesEnabled: false,
  allowsLinkPreview: false,
  // A fresh web view's first entry is the app's first page, so the iOS back swipe has no blank page to land on.
  allowsBackForwardNavigationGestures: true,
  decelerationRate: WEB_DECELERATION,
  setBuiltInZoomControls: false,
  setSupportMultipleWindows: true,
  webviewDebuggingEnabled: __DEV__,
} satisfies WebViewProps
