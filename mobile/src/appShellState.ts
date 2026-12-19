import { APP_URL, classifyNavigation } from './navigation'

/** Work the shell hands the page once it has loaded. */
export type AppShellCommand = { kind: 'navigation'; url: string }

/**
 * The shell's view of its one web view. Work waits in `pendingNavigation` until a main document has loaded, and goes back
 * there if the page fails or its renderer dies before the work lands, so nothing queued is lost.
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
  if (!state.delivering) return state
  return { ...state, pendingNavigation: state.pendingNavigation ?? state.delivering.url, delivering: null }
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
  if (!state.ready || state.delivering || !state.pendingNavigation) return { state, command: null }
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

/**
 * A link the system launched the app with. The link arrives moments after the web view starts loading the front page, so
 * the web view starts over at the link and the front page's half-finished load, or its failure, is dropped. A link
 * outside the app changes nothing.
 */
export function launchLinkReceived(state: AppShellState, url: string): AppShellState {
  const decision = classifyNavigation(url)
  if (decision.kind !== 'internal') return state
  return webViewRemounted({ ...state, lastInternalUrl: decision.url })
}
