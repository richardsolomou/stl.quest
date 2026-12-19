// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_EVENTS, nativeUserAgent, type NativePushAnswer } from '../contracts/nativeBridge'
import { disablePush, enablePush, notificationOpen, pushOptedIn, refreshPush } from './pushNotifications'

const TOKEN = 'ExponentPushToken[phone]'
const browserAgent = navigator.userAgent

/** A shell with `push` that answers every ask with `answer`, recording whether each ask may show the system prompt. */
function shellAnswering(answer: NativePushAnswer) {
  const prompts: boolean[] = []
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['push'] })}`,
  )
  window.ReactNativeWebView = {
    postMessage: (sent) => {
      prompts.push((JSON.parse(sent) as { prompt: boolean }).prompt)
      queueMicrotask(() => window.dispatchEvent(new CustomEvent(NATIVE_EVENTS.push, { detail: answer })))
    },
  }
  return prompts
}

const deviceCalls = () => vi.fn(async (_input: { data: { token: string } }) => undefined)

afterEach(() => {
  vi.restoreAllMocks()
  delete window.ReactNativeWebView
  localStorage.clear()
})

describe('turning notifications on for this phone', () => {
  it('shows the system prompt, then binds the phone to the account once notifications are allowed', async () => {
    const prompts = shellAnswering({ status: 'granted', token: TOKEN })
    const register = deviceCalls()
    await expect(enablePush('user-1', register)).resolves.toEqual({ status: 'granted', token: TOKEN })
    expect(prompts).toEqual([true])
    expect(register).toHaveBeenCalledWith({ data: { token: TOKEN } })
    expect([pushOptedIn('user-1'), pushOptedIn('user-2')]).toEqual([true, false])
  })

  it.each(['denied', 'undetermined', 'unavailable'] as const)('leaves everything as it was when the phone answers %s', async (status) => {
    shellAnswering({ status })
    const register = deviceCalls()
    await expect(enablePush('user-1', register)).resolves.toEqual({ status })
    expect(register).not.toHaveBeenCalled()
    expect(pushOptedIn('user-1')).toBe(false)
  })

  it('does not count as on when the server refuses the phone', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await expect(enablePush('user-1', vi.fn().mockRejectedValue(new Error('Forbidden')))).rejects.toThrow('Forbidden')
    expect(pushOptedIn('user-1')).toBe(false)
  })
})

describe('binding the phone again on each visit', () => {
  it('registers without the system prompt when the account asked for notifications here', async () => {
    const prompts = shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    const register = deviceCalls()
    await refreshPush('user-1', register)
    expect(prompts).toEqual([true, false])
    expect(register).toHaveBeenCalledWith({ data: { token: TOKEN } })
  })

  it('asks nothing for an account that never turned notifications on here, even when another account did', async () => {
    const prompts = shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    const register = deviceCalls()
    await refreshPush('user-2', register)
    expect(prompts).toEqual([true])
    expect(register).not.toHaveBeenCalled()
  })
})

describe('turning notifications off for this phone', () => {
  it('unbinds the phone without the system prompt, and stops binding it again', async () => {
    const prompts = shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    const unregister = deviceCalls()
    await disablePush('user-1', unregister)
    expect(unregister).toHaveBeenCalledWith({ data: { token: TOKEN } })
    const register = deviceCalls()
    await refreshPush('user-1', register)
    expect(register).not.toHaveBeenCalled()
    expect(prompts).toEqual([true, false])
  })
})

describe('opening the page from a notification', () => {
  it('stays in the workspace already open when the notification names it', () => {
    expect(notificationOpen('?workspace=ws-1', 'ws-1')).toEqual({ kind: 'current' })
  })

  it('switches to the workspace the notification names', () => {
    expect(notificationOpen('?workspace=ws-2', 'ws-1')).toEqual({ kind: 'switch', workspaceId: 'ws-2' })
  })

  it.each([
    ['an ordinary visit', ''],
    ['board filters', '?q=benchy'],
    ['a workspace with a path in it', '?workspace=..%2Fadmin'],
    ['an extra parameter', '?workspace=ws-2&next=https://example.com'],
  ])('asks for nothing on %s', (_, search) => {
    expect(notificationOpen(search, 'ws-1')).toBeUndefined()
  })
})
