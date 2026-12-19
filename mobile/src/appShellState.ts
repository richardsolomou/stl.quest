import { APP_URL, classifyNavigation } from './navigation'
import type { NativeAuthAnswer } from './nativeAuth'

/** Work the shell hands the page once it has loaded: a move, or a sign-in answer for the page to collect. */
export type AppShellCommand = { kind: 'navigation'; url: string } | { kind: 'auth'; answer: NativeAuthAnswer }

/**
 * The shell's view of its one web view. Work waits in `pendingAuth` or `pendingNavigation` until a main document has
 * loaded, and goes back there if the page fails or its renderer dies before the work lands, so nothing queued is lost.
 */
export type AppShellState = {
  /** What the web view was mounted with; changes only on a remount. */
  sourceUrl: string
  /** The last address inside the app the page reached, where a remount reopens it. */
  lastInternalUrl: string
  ready: boolean
  loadStarted: boolean
  loadFailed: boolean
  pendingNavigation: string | null
  /** A sign-in answer from the system browser, which goes before any navigation. */
  pendingAuth: NativeAuthAnswer | null
  delivering: AppShellCommand | null
  /** A new key mounts a fresh web view. */
  renderKey: number
}

export function initialAppShellState(url = APP_URL): AppShellState {
  return {
    sourceUrl: url,
    lastInternalUrl: url,
    ready: false,
    loadStarted: false,
    loadFailed: false,
    pendingNavigation: null,
    pendingAuth: null,
    delivering: null,
    renderKey: 0,
  }
}

/** Whether the change needs a render: the web view's source and key, and the error screen, decide what is on screen. */
export function appShellRenderChanged(previous: AppShellState, next: AppShellState) {
  return previous.sourceUrl !== next.sourceUrl || previous.renderKey !== next.renderKey || previous.loadFailed !== next.loadFailed
}

/** Queues a move to `url` when it stays inside the app. */
export function navigationRequested(state: AppShellState, url: string): AppShellState {
  const decision = classifyNavigation(url)
  return decision.kind === 'internal' ? { ...state, pendingNavigation: decision.url } : state
}

/** Queues a sign-in answer for the page to collect, once, however many times the system browser hands it over. */
export function authReceived(state: AppShellState, answer: NativeAuthAnswer): AppShellState {
  const delivering = state.delivering?.kind === 'auth' ? state.delivering.answer : null
  if (state.pendingAuth?.id === answer.id || delivering?.id === answer.id) return state
  return { ...state, pendingAuth: answer }
}

/**
 * Drops an answer once a page has loaded after its form post, even a page the server failed, since the post may have
 * spent it; collecting it again could only be refused.
 */
export function authSettled(state: AppShellState, id: string): AppShellState {
  const delivering = state.delivering?.kind === 'auth' && state.delivering.answer.id === id
  const pending = state.pendingAuth?.id === id
  if (!delivering && !pending) return state
  return { ...state, pendingAuth: pending ? null : state.pendingAuth, delivering: delivering ? null : state.delivering }
}

export function webNavigationChanged(state: AppShellState, url: string): AppShellState {
  const decision = classifyNavigation(url)
  return decision.kind === 'internal' ? { ...state, lastInternalUrl: decision.url } : state
}

/** A load start the web view reports, with the address of the document it last reported. iOS also names its kind. */
export type WebLoadStart = { platform: string; loading: boolean; url: string; previousUrl: string | null; navigationType?: string }

/**
 * Whether a load start stays in the current document, so no load finish follows it. Android reports history changes as
 * load starts with `loading` false, and iOS reports a fragment link as one.
 */
export function isHistoryOnlyStart({ platform, loading, url, previousUrl, navigationType }: WebLoadStart) {
  if (platform === 'android' && !loading) return true
  if (navigationType === 'reload') return false
  const next = URL.parse(url)
  const previous = previousUrl === null ? null : URL.parse(previousUrl)
  if (!next?.hash || !previous) return false
  next.hash = ''
  previous.hash = ''
  return next.href === previous.href
}

/** A new main document started loading. A failure stays on screen until a remount, whatever loads behind it. */
export function webNavigationStarted(state: AppShellState): AppShellState {
  return { ...state, ready: false, loadStarted: true }
}

function restoreDelivery(state: AppShellState): AppShellState {
  const { delivering } = state
  if (!delivering) return state
  if (delivering.kind === 'auth') return { ...state, pendingAuth: state.pendingAuth ?? delivering.answer, delivering: null }
  return { ...state, pendingNavigation: state.pendingNavigation ?? delivering.url, delivering: null }
}

export function webLoadFailed(state: AppShellState): AppShellState {
  return { ...restoreDelivery(state), ready: false, loadFailed: true }
}

/** A load finished; it counts as ready only once `confirmWebLoadSucceeded` sees no failure reported meanwhile. */
export function webLoadFinished(state: AppShellState, url: string): AppShellState {
  const navigated = webNavigationChanged(state, url)
  return state.ready && !state.loadStarted ? navigated : { ...navigated, ready: false }
}

export function confirmWebLoadSucceeded(state: AppShellState): AppShellState {
  if (!state.loadStarted || state.loadFailed) return state
  return { ...state, ready: true, loadStarted: false, delivering: null }
}

/** Takes the next piece of queued work once the page is ready and nothing else is on its way. */
export function drainAppShell(state: AppShellState): { state: AppShellState; command: AppShellCommand | null } {
  if (!state.ready || state.delivering) return { state, command: null }
  if (state.pendingAuth) {
    const command: AppShellCommand = { kind: 'auth', answer: state.pendingAuth }
    return { state: { ...state, pendingAuth: null, delivering: command }, command }
  }
  if (!state.pendingNavigation) return { state, command: null }
  const command: AppShellCommand = { kind: 'navigation', url: state.pendingNavigation }
  return { state: { ...state, pendingNavigation: null, delivering: command }, command }
}

/** Mounts a fresh web view at the last address inside the app, after a crash, a failed load, or a retry. */
export function webViewRemounted(state: AppShellState): AppShellState {
  const restored = restoreDelivery(state)
  return {
    ...restored,
    sourceUrl: restored.lastInternalUrl,
    ready: false,
    loadStarted: false,
    loadFailed: false,
    renderKey: restored.renderKey + 1,
  }
}
