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
  it('hands a sign-in to a shell that runs the verified sign-in', () => {
    const posted = openInShell(['verified-auth-session'])

    expect(askShellForProvider({ action: 'sign-in', provider: 'discord', next: '/invite/abc', requestSignUp: true })).toBe(true)
    expect(posted).toEqual([{ type: 'auth-session', action: 'sign-in', provider: 'discord', next: '/invite/abc', requestSignUp: true }])
  })

  it('asks for no sign-up unless the caller does', () => {
    const posted = openInShell(['verified-auth-session'])

    askShellForProvider({ action: 'link', provider: 'apple', next: '/account' })

    expect(posted).toEqual([{ type: 'auth-session', action: 'link', provider: 'apple', next: '/account', requestSignUp: false }])
  })

  it('leaves the web redirect to an ordinary browser', () => {
    expect(askShellForProvider({ action: 'sign-in', provider: 'google', next: '/' })).toBe(false)
  })

  it.each([[[]], [['auth-session', 'auth-session-apple']]])(
    'hands nothing to a shell with %o, which answers on a custom scheme any app could claim',
    (capabilities) => {
      const posted = openInShell(capabilities)

      expect(askShellForProvider({ action: 'sign-in', provider: 'google', next: '/' })).toBe(false)
      expect(posted).toEqual([])
    },
  )
})
