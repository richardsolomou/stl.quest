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
 * Whether a load start stays in the current document, so no load finish follows it. Android reports history changes,
 * fragment links included, as load starts with `loading` false, and sends no kind, so a reload while loading counts as a
 * new document whatever its address. iOS reports a fragment link as a load start and names a reload.
 */
export function isHistoryOnlyStart({ platform, loading, url, previousUrl, navigationType }: WebLoadStart) {
  if (platform === 'android') return !loading
  if (navigationType === 'reload') return false
  return isFragmentMove(url, previousUrl)
}

/** Whether going from `previousUrl` to `url` only follows a fragment of the same document, so no document loads. */
function isFragmentMove(url: string, previousUrl: string | null) {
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

/** The shell and the address of the document on screen, which a download's load start goes back to. */
export type DocumentSnapshot = { state: AppShellState; url: string | null }

/**
 * The document to go back to if a load start turns into a download. A later start before any finish replaces a load
 * that never showed, such as a second tap on a download, so the first snapshot since the last finish stays.
 */
export function documentBeforeLoadStart(saved: DocumentSnapshot | null, state: AppShellState, url: string | null): DocumentSnapshot {
  return saved ?? { state, url }
}

/**
 * The kept snapshot once a history change moved the document on screen. A load start that iOS drops without a word leaves
 * its snapshot behind, and the document it names can move on before a download goes back to it.
 */
export function documentMoved(saved: DocumentSnapshot | null, url: string): DocumentSnapshot | null {
  return saved && { state: webNavigationChanged(saved.state, url), url }
}

/**
 * Whether a download came from a frame while the main document loads `startedUrl`. The web view names only the file, and
 * reports each redirect of the main document as another load start, so a main document that turned into a download is the
 * last one it reported.
 */
export function isFrameDownload(downloadUrl: string, startedUrl: string | null) {
  const file = (url: string | null) => url?.replace(/#.*$/, '')
  return file(downloadUrl) !== file(startedUrl)
}

/**
 * A load start that turned into a download. iOS reports the download's load start and then cancels it for the shell's
 * download handler, and no load finish follows, so the shell goes back to the document it was showing, as `before` the
 * start, and keeps any work queued since. A failure since then keeps the error screen and its queued work.
 */
export function webDownloadStarted(state: AppShellState, before: AppShellState): AppShellState {
  const ready = before.ready && !state.loadFailed
  return { ...state, ready, loadStarted: before.loadStarted, lastInternalUrl: before.lastInternalUrl }
}

/**
 * What Android Back does: go back in the page, or leave it to the system, which leaves the app. The error screen stays
 * until a remount whatever loads behind it, so Back there leaves the app as it does on the first page.
 */
export function backPressAction(state: AppShellState, canGoBack: boolean): 'web-back' | 'system' {
  return canGoBack && !state.loadFailed ? 'web-back' : 'system'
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

/**
 * Takes the next piece of queued work once the page is ready and nothing else is on its way. A move to a fragment of the
 * page on screen loads no document, so no load finish would end its delivery, and the next work need not wait for it.
 */
export function drainAppShell(state: AppShellState): { state: AppShellState; command: AppShellCommand | null } {
  if (!state.ready || state.delivering) return { state, command: null }
  if (state.pendingAuth) {
    const command: AppShellCommand = { kind: 'auth', answer: state.pendingAuth }
    return { state: { ...state, pendingAuth: null, delivering: command }, command }
  }
  if (!state.pendingNavigation) return { state, command: null }
  const command: AppShellCommand = { kind: 'navigation', url: state.pendingNavigation }
  const delivering = isFragmentMove(command.url, state.lastInternalUrl) ? null : command
  return { state: { ...state, pendingNavigation: null, delivering }, command }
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
