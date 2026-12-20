// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_EVENTS, nativeUserAgent, type NativePushAnswer } from '../contracts/nativeBridge'
import { disablePush, enablePush, notificationOpen, pushOptedIn, refreshPush } from './pushNotifications'

const TOKEN = 'ExponentPushToken[phone]'
const NEW_TOKEN = 'ExponentPushToken[phone-2]'
const browserAgent = navigator.userAgent

function inShell() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['push', 'push-question-ids'] })}`,
  )
}

/**
 * A shell with `push` that answers every ask with `answer`, after `delayMs` when given, recording whether each ask may show
 * the system prompt.
 */
function shellAnswering(answer: NativePushAnswer, delayMs?: number) {
  const prompts: boolean[] = []
  inShell()
  window.ReactNativeWebView = {
    postMessage: (sent) => {
      const { prompt, id } = JSON.parse(sent) as { prompt: boolean; id: string }
      prompts.push(prompt)
      const answerPage = () => window.dispatchEvent(new CustomEvent(NATIVE_EVENTS.push, { detail: { ...answer, id } }))
      if (delayMs === undefined) queueMicrotask(answerPage)
      else setTimeout(answerPage, delayMs)
    },
  }
  return prompts
}

/** A shell with `push` that never answers. */
function shellSilent() {
  inShell()
  window.ReactNativeWebView = { postMessage: () => undefined }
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

  it.each(['denied', 'undetermined', 'unavailable', 'failed'] as const)(
    'leaves everything as it was when the phone answers %s',
    async (status) => {
      shellAnswering({ status })
      const register = deviceCalls()
      await expect(enablePush('user-1', register)).resolves.toEqual({ status })
      expect(register).not.toHaveBeenCalled()
      expect(pushOptedIn('user-1')).toBe(false)
    },
  )

  it('counts a shell that never answers as a passing failure', async () => {
    vi.useFakeTimers()
    try {
      shellSilent()
      const turningOn = enablePush('user-1', deviceCalls())
      await vi.advanceTimersByTimeAsync(120_000)
      expect(await turningOn).toEqual({ status: 'failed' })
      expect(pushOptedIn('user-1')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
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
    await refreshPush('user-1', register, deviceCalls())
    expect(prompts).toEqual([true, false])
    expect(register).toHaveBeenCalledWith({ data: { token: TOKEN } })
  })

  it('asks nothing for an account that never turned notifications on here, even when another account did', async () => {
    const prompts = shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    const register = deviceCalls()
    await refreshPush('user-2', register, deviceCalls())
    expect(prompts).toEqual([true])
    expect(register).not.toHaveBeenCalled()
  })

  it('turns the phone off when notifications were turned off in the phone’s settings', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    shellAnswering({ status: 'denied' })
    const unregister = deviceCalls()
    await refreshPush('user-1', deviceCalls(), unregister)
    expect(unregister).toHaveBeenCalledWith({ data: { token: TOKEN } })
    expect(pushOptedIn('user-1')).toBe(false)
  })

  it('keeps the phone on when the token could not be read this time', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    shellAnswering({ status: 'failed' })
    const unregister = deviceCalls()
    await refreshPush('user-1', deviceCalls(), unregister)
    expect(unregister).not.toHaveBeenCalled()
    expect(pushOptedIn('user-1')).toBe(true)
  })

  it('remembers a new token the system hands out, so turning off later unbinds that one', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    shellAnswering({ status: 'granted', token: NEW_TOKEN })
    await refreshPush('user-1', deviceCalls(), deviceCalls())
    const unregister = deviceCalls()
    await disablePush('user-1', unregister)
    expect(unregister).toHaveBeenCalledWith({ data: { token: NEW_TOKEN } })
  })
})

describe('turning notifications off for this phone', () => {
  it('unbinds the phone it registered without asking the shell, and stops binding it again', async () => {
    const prompts = shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    const unregister = deviceCalls()
    await disablePush('user-1', unregister)
    expect(unregister).toHaveBeenCalledWith({ data: { token: TOKEN } })
    const register = deviceCalls()
    await refreshPush('user-1', register, deviceCalls())
    expect(register).not.toHaveBeenCalled()
    expect(prompts).toEqual([true])
  })

  it('unbinds the phone even when it no longer hands out a token', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    shellAnswering({ status: 'denied' })
    const unregister = deviceCalls()
    await disablePush('user-1', unregister)
    expect(unregister).toHaveBeenCalledWith({ data: { token: TOKEN } })
    expect(pushOptedIn('user-1')).toBe(false)
  })

  it('stays on, and fails, when the server cannot be told', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    await expect(disablePush('user-1', vi.fn().mockRejectedValue(new Error('offline')))).rejects.toThrow('offline')
    expect(pushOptedIn('user-1')).toBe(true)
  })

  it('wins over a visit’s refresh that was still waiting on the shell', async () => {
    shellAnswering({ status: 'granted', token: TOKEN })
    await enablePush('user-1', deviceCalls())
    shellAnswering({ status: 'granted', token: TOKEN }, 20)
    const calls: string[] = []
    const register = vi.fn(async () => void calls.push('register'))
    const unregister = vi.fn(async () => void calls.push('unregister'))
    await Promise.all([refreshPush('user-1', register, unregister), disablePush('user-1', unregister)])
    expect(calls.at(-1)).toBe('unregister')
    expect(pushOptedIn('user-1')).toBe(false)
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
