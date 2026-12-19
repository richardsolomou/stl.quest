import { describe, expect, it, vi } from 'vitest'
import { listenForAppLinks, type LinkSource } from './appLinkListener'
import { type AppShellState, initialAppShellState, navigationRequested } from './appShellState'

function fakeLinks(initial: Promise<string | null | undefined>) {
  const listeners: ((event: { url: string }) => void)[] = []
  const remove = vi.fn()
  const links: LinkSource = {
    getInitialURL: () => initial,
    addEventListener: (_type, listener) => {
      listeners.push(listener)
      return { remove }
    },
  }
  return { links, remove, tap: (url: string) => listeners.forEach((listener) => listener({ url })) }
}

function fakeShell() {
  let state: AppShellState = initialAppShellState()
  const startOver = vi.fn((next: AppShellState) => (state = next))
  const navigate = vi.fn((next: AppShellState) => (state = next))
  return { shell: { current: () => state, startOver, navigate }, startOver, navigate }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('verified links', () => {
  it('start the web view over at the link that launched the app', async () => {
    const { links } = fakeLinks(Promise.resolve('https://stl.quest/invite/abc'))
    const { shell, startOver } = fakeShell()
    listenForAppLinks(links, shell)
    await settle()
    expect(startOver).toHaveBeenCalledOnce()
    expect(startOver.mock.calls[0]?.[0]).toMatchObject({ sourceUrl: 'https://stl.quest/invite/abc' })
  })

  it('leave the first page alone without a launch link, or for one outside the app', async () => {
    for (const initial of [null, 'https://evil.example/invite/abc', 'stlquest://native-auth?provider=google']) {
      const { links } = fakeLinks(Promise.resolve(initial))
      const { shell, startOver } = fakeShell()
      listenForAppLinks(links, shell)
      await settle()
      expect(startOver).not.toHaveBeenCalled()
    }
  })

  it('ignore a launch link that arrives after the app stopped listening', async () => {
    const { links } = fakeLinks(Promise.resolve('https://stl.quest/plan'))
    const { shell, startOver } = fakeShell()
    listenForAppLinks(links, shell)()
    await settle()
    expect(startOver).not.toHaveBeenCalled()
  })

  it('keep the first page when the launch link cannot be read', async () => {
    const { links, tap } = fakeLinks(Promise.reject(new Error('no activity')))
    const { shell, startOver, navigate } = fakeShell()
    listenForAppLinks(links, shell)
    await settle()
    expect(startOver).not.toHaveBeenCalled()
    tap('https://stl.quest/plan')
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('navigate the running app to a tapped link', () => {
    const { links, tap } = fakeLinks(new Promise(() => {}))
    const { shell, navigate } = fakeShell()
    listenForAppLinks(links, shell)
    tap('https://stl.quest/archive')
    expect(navigate).toHaveBeenCalledWith(navigationRequested(initialAppShellState(), 'https://stl.quest/archive'))
    expect(navigate.mock.calls[0]?.[0]).toMatchObject({ pendingNavigation: 'https://stl.quest/archive' })
  })

  it('stop following tapped links once the app stops listening', () => {
    const { links, remove } = fakeLinks(new Promise(() => {}))
    listenForAppLinks(links, fakeShell().shell)()
    expect(remove).toHaveBeenCalledOnce()
  })
})
