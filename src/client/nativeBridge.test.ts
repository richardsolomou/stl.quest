// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_EVENTS, nativeUserAgent, type NativeCapability, type NativeMessage, type NativePlatform } from '../contracts/nativeBridge'
import { appPlatform, isNativeShell, postNative, requestNativePush, supportsNative } from './nativeBridge'

const capability: NativeCapability = 'push'
const message: NativeMessage = { type: 'push-token', prompt: false }

const browserAgent = navigator.userAgent

function openInShell(platform: NativePlatform, capabilities: string[]) {
  const posted: string[] = []
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform, capabilities })}`,
  )
  window.ReactNativeWebView = { postMessage: (sent) => posted.push(sent) }
  return posted
}

afterEach(() => {
  vi.restoreAllMocks()
  delete window.ReactNativeWebView
})

describe('in an ordinary browser', () => {
  it('reports the web platform', () => {
    expect([appPlatform(), isNativeShell()]).toEqual(['web', false])
  })

  it('falls back to the web for every capability', () => {
    expect([supportsNative(capability), postNative(capability, message)]).toEqual([false, false])
  })

  it('falls back to the web even when its user agent claims the shell', () => {
    openInShell('ios', [capability])
    delete window.ReactNativeWebView
    expect([supportsNative(capability), postNative(capability, message)]).toEqual([false, false])
  })
})

describe('in a shell', () => {
  it.each(['ios', 'android'] as const)('reports the %s platform', (platform) => {
    openInShell(platform, [])
    expect([appPlatform(), isNativeShell()]).toEqual([platform, true])
  })

  it('counts as the shell for store policy without the message channel or any capability', () => {
    openInShell('android', [])
    delete window.ReactNativeWebView
    expect([isNativeShell(), supportsNative(capability)]).toEqual([true, false])
  })

  it('counts as the shell for store policy when a newer shell writes a token this page cannot fully read', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`${browserAgent} STLQuestNative/3.0.0-beta.1 (ios; Share Sheet)`)
    expect([isNativeShell(), appPlatform()]).toEqual([true, 'ios'])
  })

  it('falls back to the web for a capability the shell lacks', () => {
    const posted = openInShell('android', ['something-else'])
    expect([supportsNative(capability), postNative(capability, message), posted]).toEqual([false, false, []])
  })

  it('uses a capability the shell announces', () => {
    const posted = openInShell('ios', [capability])
    expect([supportsNative(capability), postNative(capability, message), posted]).toEqual([true, true, [JSON.stringify(message)]])
  })
})

describe('asking the shell for a push token', () => {
  const answer = (detail: unknown) => window.dispatchEvent(new CustomEvent(NATIVE_EVENTS.push, { detail }))

  it('gets nothing in an ordinary browser, or in a shell without push, and posts nothing', async () => {
    await expect(requestNativePush(true)).resolves.toBeNull()
    const posted = openInShell('ios', ['something-else'])
    await expect(requestNativePush(true)).resolves.toBeNull()
    expect(posted).toEqual([])
  })

  it('asks with or without the system prompt and takes the token the shell sends back', async () => {
    const posted = openInShell('android', ['push'])
    const asked = requestNativePush(true)
    answer({ status: 'granted', token: 'ExponentPushToken[abc]' })
    await expect(asked).resolves.toEqual({ status: 'granted', token: 'ExponentPushToken[abc]' })
    const silent = requestNativePush(false)
    answer({ status: 'denied' })
    await expect(silent).resolves.toEqual({ status: 'denied' })
    expect(posted.map((sent) => JSON.parse(sent))).toEqual([
      { type: 'push-token', prompt: true },
      { type: 'push-token', prompt: false },
    ])
  })

  it('ignores an answer it cannot read and gives up when no answer comes in time', async () => {
    vi.useFakeTimers()
    try {
      openInShell('ios', ['push'])
      const asked = requestNativePush(false, 1_000)
      answer({ status: 'granted', token: 42 })
      answer('granted')
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(asked).resolves.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
