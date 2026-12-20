// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeUserAgent } from '../contracts/nativeBridge'
import { askShellForProvider } from './nativeAuth'

const browserAgent = navigator.userAgent

function openInShell(capabilities: string[]) {
  const posted: unknown[] = []
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'android', capabilities })}`,
  )
  window.ReactNativeWebView = { postMessage: (sent) => posted.push(JSON.parse(sent)) }
  return posted
}

afterEach(() => {
  vi.restoreAllMocks()
  delete window.ReactNativeWebView
})

describe('asking the shell for a provider', () => {
  it('hands a sign-in to a shell that runs auth sessions', () => {
    const posted = openInShell(['auth-session'])

    expect(askShellForProvider({ action: 'sign-in', provider: 'discord', next: '/invite/abc', requestSignUp: true })).toBe(true)
    expect(posted).toEqual([{ type: 'auth-session', action: 'sign-in', provider: 'discord', next: '/invite/abc', requestSignUp: true }])
  })

  it('asks for no sign-up unless the caller does', () => {
    const posted = openInShell(['auth-session'])

    askShellForProvider({ action: 'link', provider: 'oidc', next: '/account' })

    expect(posted).toEqual([{ type: 'auth-session', action: 'link', provider: 'oidc', next: '/account', requestSignUp: false }])
  })

  it('leaves the web redirect to an ordinary browser', () => {
    expect(askShellForProvider({ action: 'sign-in', provider: 'google', next: '/' })).toBe(false)
  })

  it('hands Apple only to a shell that knows it, leaving the web redirect to a shell built before Apple', () => {
    const older = openInShell(['auth-session'])

    expect(askShellForProvider({ action: 'sign-in', provider: 'apple', next: '/' })).toBe(false)
    expect(older).toEqual([])

    const current = openInShell(['auth-session', 'auth-session-apple'])

    expect(askShellForProvider({ action: 'link', provider: 'apple', next: '/account' })).toBe(true)
    expect(current).toEqual([{ type: 'auth-session', action: 'link', provider: 'apple', next: '/account', requestSignUp: false }])
  })

  it('leaves the web redirect to an older shell without auth sessions', () => {
    const posted = openInShell([])

    expect(askShellForProvider({ action: 'sign-in', provider: 'google', next: '/' })).toBe(false)
    expect(posted).toEqual([])
  })
})
