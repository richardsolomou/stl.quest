// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readNativeLinkNext } from '../contracts/nativeAuth'
import { nativeUserAgent } from '../contracts/nativeBridge'
import { askShellForProvider, askShellToLink } from './nativeAuth'

/** Better Auth's client keeps the `fetch` it finds when it loads, so the test's server stands there before it does. */
const server = vi.hoisted(() => {
  const played: { fetch: (request: Request) => Promise<Response> } = { fetch: async () => new Response(null, { status: 503 }) }
  globalThis.fetch = (input, init) => played.fetch(new Request(input instanceof URL ? input.href : input, init))
  return played
})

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

describe('asking the shell to link a provider', () => {
  /** Plays the server's answer to the page's request for an intent, and records what the page asked for. */
  function serverAnswers(answer: () => Response) {
    const asked: { path: string; body: unknown }[] = []
    server.fetch = async (request) => {
      asked.push({ path: new URL(request.url).pathname, body: await request.json() })
      return answer()
    }
    return asked
  }

  it('names the intent the server recorded for this account in the message', async () => {
    const posted = openInShell(['verified-auth-session'])
    const asked = serverAnswers(() => Response.json({ intent: 'intent-1' }))

    expect(await askShellToLink('discord', '/account')).toBe(true)
    expect(asked).toEqual([{ path: '/api/auth/native-auth-token/link', body: { provider: 'discord' } }])
    expect(posted).toEqual([{ type: 'auth-session', action: 'link', provider: 'discord', next: expect.any(String), requestSignUp: false }])
    expect(readNativeLinkNext((posted[0] as { next: string }).next)).toEqual({ next: '/account', intent: 'intent-1' })
  })

  it('asks nothing of the shell when the server records no intent', async () => {
    const posted = openInShell(['verified-auth-session'])
    serverAnswers(() => Response.json({ message: 'native_sign_in_off' }, { status: 403 }))

    await expect(askShellToLink('discord', '/account')).rejects.toThrow('native_sign_in_off')
    expect(posted).toEqual([])
  })

  it('leaves the web redirect to an ordinary browser, without an intent', async () => {
    const asked = serverAnswers(() => Response.json({ intent: 'intent-1' }))

    expect(await askShellToLink('google', '/account')).toBe(false)
    expect(asked).toEqual([])
  })
})
