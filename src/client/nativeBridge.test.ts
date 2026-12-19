// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeUserAgent, type NativeCapability, type NativeMessage, type NativePlatform } from '../contracts/nativeBridge'
import { appPlatform, isNativeShell, postNative, supportsNative } from './nativeBridge'

// No capability has shipped yet, so these stand in for the first one a feature adds.
const capability = 'future-capability' as NativeCapability
const message = { type: 'native-future' } as unknown as NativeMessage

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
