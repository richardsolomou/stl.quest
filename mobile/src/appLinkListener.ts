import { type AppShellState, launchLinkReceived, navigationRequested } from './appShellState'

/** The part of React Native's `Linking` that delivers the links the system opens the app with. */
export type LinkSource = {
  getInitialURL(): Promise<string | null | undefined>
  addEventListener(type: 'url', listener: (event: { url: string }) => void): { remove(): void }
}

/** How the listener reads and changes the shell. */
export type AppLinkShell = {
  current(): AppShellState
  /** Commits a state whose web view starts over at its source. */
  startOver(state: AppShellState): void
  /** Commits a state and delivers the navigation it holds. */
  navigate(state: AppShellState): void
}

/** Opens verified links in the shell: the link that launched the app, and each one tapped while it runs. Returns the cleanup. */
export function listenForAppLinks(links: LinkSource, shell: AppLinkShell): () => void {
  let active = true
  void links
    .getInitialURL()
    .then((url) => {
      if (!url || !active) return
      const launched = launchLinkReceived(shell.current(), url)
      if (launched !== shell.current()) shell.startOver(launched)
    })
    .catch(() => {
      // Without the launch link the app stays at its first page.
    })
  const subscription = links.addEventListener('url', ({ url }) => shell.navigate(navigationRequested(shell.current(), url)))
  return () => {
    active = false
    subscription.remove()
  }
}
