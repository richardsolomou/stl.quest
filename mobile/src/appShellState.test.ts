import { describe, expect, it } from 'vitest'
import {
  appShellRenderChanged,
  confirmWebLoadSucceeded,
  drainAppShell,
  initialAppShellState,
  navigationRequested,
  webLoadFailed,
  webLoadFinished,
  webNavigationChanged,
  webNavigationStarted,
  webViewRemounted,
  type AppShellState,
} from './appShellState'

function load(state: AppShellState, url = state.sourceUrl, platform = 'ios') {
  return confirmWebLoadSucceeded(webLoadFinished(webNavigationStarted(state, platform, true), url))
}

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
    const failed = webLoadFailed(webNavigationStarted(initialAppShellState(), 'ios', true))
    expect(confirmWebLoadSucceeded(webLoadFinished(failed, 'https://stl.quest/')).ready).toBe(false)
  })

  it('keeps a loaded page ready through an Android history-only change', () => {
    const loaded = load(initialAppShellState(), undefined, 'android')
    expect(webNavigationStarted(loaded, 'android', false).ready).toBe(true)
  })

  it('treats an iOS load start as a new document', () => {
    expect(webNavigationStarted(load(initialAppShellState()), 'ios', false).ready).toBe(false)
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

  it('ignores a stale finish from a web view it replaced', () => {
    const remounted = webViewRemounted(load(initialAppShellState()))
    expect(confirmWebLoadSucceeded(webLoadFinished(remounted, 'https://stl.quest/')).ready).toBe(false)
  })

  it('retries a failed load with a fresh web view', () => {
    const failed = webLoadFailed(webNavigationStarted(initialAppShellState(), 'ios', true))
    expect(webViewRemounted(failed)).toMatchObject({ loadFailed: false, renderKey: 1, sourceUrl: 'https://stl.quest/' })
  })

  it('renders only when the web view source or key changes', () => {
    const state = initialAppShellState()
    expect([appShellRenderChanged(state, load(state)), appShellRenderChanged(state, webViewRemounted(state))]).toEqual([false, true])
  })
})
