import { describe, expect, it } from 'vitest'
import {
  appShellRenderChanged,
  authReceived,
  authSettled,
  confirmWebLoadSucceeded,
  drainAppShell,
  initialAppShellState,
  isHistoryOnlyStart,
  navigationRequested,
  webLoadFailed,
  webLoadFinished,
  webNavigationChanged,
  webNavigationStarted,
  webViewRemounted,
  type AppShellState,
  type WebLoadStart,
} from './appShellState'

function load(state: AppShellState, url = state.sourceUrl) {
  return confirmWebLoadSucceeded(webLoadFinished(webNavigationStarted(state), url))
}

const answer = { id: 'i'.repeat(32), token: 't'.repeat(43), verifier: 'v'.repeat(43), next: '/plan' }

describe('the application shell', () => {
  it('opens the hosted service', () => {
    expect(initialAppShellState()).toMatchObject({ sourceUrl: 'https://stl.quest/', ready: false, renderKey: 0 })
  })

  it('becomes ready once its first page loads', () => {
    expect(load(initialAppShellState()).ready).toBe(true)
  })

  it('holds queued navigation until a page has loaded', () => {
    const queued = navigationRequested(initialAppShellState(), 'https://stl.quest/w/farm')
    expect({ before: drainAppShell(queued).command, after: drainAppShell(load(queued)).command }).toEqual({
      before: null,
      after: { kind: 'navigation', url: 'https://stl.quest/w/farm' },
    })
  })

  it('queues only addresses inside the app', () => {
    expect(navigationRequested(initialAppShellState(), 'https://evil.example/').pendingNavigation).toBeNull()
  })

  it('sends one navigation at a time', () => {
    const loaded = load(initialAppShellState())
    const delivering = drainAppShell(navigationRequested(loaded, 'https://stl.quest/a')).state
    expect(drainAppShell(navigationRequested(delivering, 'https://stl.quest/b')).command).toBeNull()
  })

  it('finishes a navigation when its page loads', () => {
    const delivering = drainAppShell(navigationRequested(load(initialAppShellState()), 'https://stl.quest/a')).state
    expect(load(delivering, 'https://stl.quest/a')).toMatchObject({ delivering: null, lastInternalUrl: 'https://stl.quest/a', ready: true })
  })

  it('does not drain queued work after a failed load', () => {
    const delivering = drainAppShell(navigationRequested(load(initialAppShellState()), 'https://stl.quest/a')).state
    expect(drainAppShell(webLoadFailed(delivering))).toEqual({
      state: expect.objectContaining({ ready: false, loadFailed: true, pendingNavigation: 'https://stl.quest/a', delivering: null }),
      command: null,
    })
  })

  it('does not count a load that failed before it finished as ready', () => {
    const failed = webLoadFailed(webNavigationStarted(initialAppShellState()))
    expect(confirmWebLoadSucceeded(webLoadFinished(failed, 'https://stl.quest/')).ready).toBe(false)
  })

  it('treats an Android load start without loading as a history-only change, loaded or not', () => {
    const start = { platform: 'android', loading: false, url: 'https://stl.quest/w/farm', previousUrl: 'https://stl.quest/' }
    expect([isHistoryOnlyStart(start), isHistoryOnlyStart({ ...start, previousUrl: null })]).toEqual([true, true])
  })

  it('treats a load start that changes only the fragment as the same document', () => {
    expect(
      isHistoryOnlyStart({
        platform: 'ios',
        loading: false,
        url: 'https://stl.quest/w/farm#plates',
        previousUrl: 'https://stl.quest/w/farm',
      }),
    ).toBe(true)
  })

  it.each([
    [
      'an iOS load start on another page',
      { platform: 'ios', loading: false, url: 'https://stl.quest/w/farm', previousUrl: 'https://stl.quest/' },
    ],
    [
      'an Android load that is loading',
      { platform: 'android', loading: true, url: 'https://stl.quest/w/farm', previousUrl: 'https://stl.quest/' },
    ],
    ['the first load', { platform: 'ios', loading: true, url: 'https://stl.quest/#top', previousUrl: null }],
    [
      'a reload of the same page',
      { platform: 'ios', loading: false, url: 'https://stl.quest/w/farm', previousUrl: 'https://stl.quest/w/farm' },
    ],
    [
      'an iOS reload of an address with a fragment',
      {
        platform: 'ios',
        loading: false,
        url: 'https://stl.quest/#docker',
        previousUrl: 'https://stl.quest/#docker',
        navigationType: 'reload',
      },
    ],
  ])('treats %s as a new document', (_, start: WebLoadStart) => {
    expect(isHistoryOnlyStart(start)).toBe(false)
  })

  it('ignores a stale finish from a web view it replaced', () => {
    const remounted = webViewRemounted(load(initialAppShellState()))
    expect(confirmWebLoadSucceeded(webLoadFinished(remounted, 'https://stl.quest/')).ready).toBe(false)
  })

  it('keeps a failed load failed through later load starts until a remount', () => {
    const failed = webLoadFailed(webNavigationStarted(initialAppShellState()))
    expect(confirmWebLoadSucceeded(webLoadFinished(webNavigationStarted(failed), 'https://stl.quest/'))).toMatchObject({
      loadFailed: true,
      ready: false,
    })
  })

  it('remembers the last address inside the app, not one outside it', () => {
    const visited = webNavigationChanged(load(initialAppShellState()), 'https://stl.quest/w/farm/board')
    expect(webNavigationChanged(visited, 'https://www.printables.com/').lastInternalUrl).toBe('https://stl.quest/w/farm/board')
  })

  it('reopens the last address and keeps interrupted work when the renderer dies', () => {
    const visited = webNavigationChanged(load(initialAppShellState()), 'https://stl.quest/w/farm')
    const delivering = drainAppShell(navigationRequested(visited, 'https://stl.quest/w/farm/board')).state
    const remounted = webViewRemounted(delivering)
    expect(remounted).toMatchObject({
      sourceUrl: 'https://stl.quest/w/farm',
      pendingNavigation: 'https://stl.quest/w/farm/board',
      delivering: null,
      ready: false,
      renderKey: 1,
    })
    expect(appShellRenderChanged(delivering, remounted)).toBe(true)
  })

  it('retries a failed load with a fresh web view', () => {
    const failed = webLoadFailed(webNavigationStarted(initialAppShellState()))
    expect(webViewRemounted(failed)).toMatchObject({ loadFailed: false, renderKey: 1, sourceUrl: 'https://stl.quest/' })
  })

  it('renders only when the web view source, its key, or a failure changes', () => {
    const state = initialAppShellState()
    expect([
      appShellRenderChanged(state, load(state)),
      appShellRenderChanged(state, webViewRemounted(state)),
      appShellRenderChanged(state, webLoadFailed(state)),
    ]).toEqual([false, true, true])
  })
})

describe('a sign-in answer from the system browser', () => {
  it('waits for a loaded page, then goes before any queued navigation', () => {
    const queued = authReceived(navigationRequested(initialAppShellState(), 'https://stl.quest/a'), answer)
    const first = drainAppShell(load(queued))
    expect([drainAppShell(queued).command, first.command]).toEqual([null, { kind: 'auth', answer }])
    expect(drainAppShell(load(first.state)).command).toEqual({ kind: 'navigation', url: 'https://stl.quest/a' })
  })

  it('is collected once however many times the browser hands it over', () => {
    const delivering = drainAppShell(authReceived(load(initialAppShellState()), answer)).state
    expect([authReceived(authReceived(initialAppShellState(), answer), answer).pendingAuth, authReceived(delivering, answer)]).toEqual([
      answer,
      delivering,
    ])
  })

  it('goes back in the queue when the page fails or the web view remounts before it lands', () => {
    const delivering = drainAppShell(authReceived(load(initialAppShellState()), answer)).state
    expect([webLoadFailed(delivering).pendingAuth, webViewRemounted(delivering).pendingAuth]).toEqual([answer, answer])
  })

  it('stays settled once a page lands, even one the server fails, since the form post may have spent it', () => {
    const delivering = drainAppShell(authReceived(load(initialAppShellState()), answer)).state
    const failedFirst = authSettled(webLoadFailed(delivering), answer.id)
    const settledFirst = webLoadFailed(authSettled(delivering, answer.id))
    expect([failedFirst.pendingAuth, failedFirst.delivering, settledFirst.pendingAuth, settledFirst.delivering]).toEqual([
      null,
      null,
      null,
      null,
    ])
  })

  it('settles only the answer that landed', () => {
    const queued = authReceived(initialAppShellState(), answer)
    const delivering = drainAppShell(authReceived(load(initialAppShellState()), answer)).state
    expect([authSettled(queued, 'o'.repeat(32)), authSettled(delivering, 'o'.repeat(32))]).toEqual([queued, delivering])
  })
})
