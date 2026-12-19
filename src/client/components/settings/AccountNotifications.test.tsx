// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_EVENTS, nativeUserAgent, type NativePushAnswer } from '../../../contracts/nativeBridge'
import type { Identity } from '../../../core/types'
import { refreshPush } from '../../pushNotifications'
import { AccountNotifications } from './AccountNotifications'

const { registerPushDevice, unregisterPushDevice } = vi.hoisted(() => ({
  registerPushDevice: vi.fn(async (_input: { data: { token: string } }) => null),
  unregisterPushDevice: vi.fn(async (_input: { data: { token: string } }) => null),
}))

vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('../../../server/fns', () => ({ registerPushDevice, unregisterPushDevice, updateNotificationPreference: vi.fn() }))
vi.mock('../../queries', () => ({
  sessionQuery: (workspaceSlug: string) => ({ queryKey: ['session', workspaceSlug], queryFn: async () => ({}) }),
  notificationPreferencesQuery: (workspaceSlug: string) => ({
    queryKey: ['notification-preferences', workspaceSlug],
    queryFn: async () => ({}),
  }),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TOKEN = 'ExponentPushToken[phone]'
const browserAgent = navigator.userAgent
const maker: Identity = { id: 'user-1', email: 'maker@example.com', name: 'Maker', role: 'requester' }

let root: Root | undefined
let container: HTMLElement

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.restoreAllMocks()
  vi.clearAllMocks()
  delete window.ReactNativeWebView
  localStorage.clear()
})

/** Puts the page inside an app shell with `push` that answers every ask with `answer`. */
function inApp(answer: NativePushAnswer) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['push', 'push-question-ids'] })}`,
  )
  window.ReactNativeWebView = {
    postMessage: (sent) => {
      const { id } = JSON.parse(sent) as { id: string }
      queueMicrotask(() => window.dispatchEvent(new CustomEvent(NATIVE_EVENTS.push, { detail: { ...answer, id } })))
    },
  }
}

async function render(identity: Identity = maker) {
  container = document.createElement('div')
  root = createRoot(container)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  queryClient.setQueryData(['session', 'northside'], { identity })
  queryClient.setQueryData(['notification-preferences', 'northside'], { 'print-ready': true })
  await act(async () =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <AccountNotifications workspaceSlug="northside" workspaceName="Northside" emailConfigured />
      </QueryClientProvider>,
    ),
  )
}

/** The phone switch, found in the field that names it; Base UI keeps the id on a hidden input. */
const phoneSwitch = () =>
  [...container.querySelectorAll('[data-slot="field"]')]
    .find((field) => field.textContent?.includes('Notify this phone'))
    ?.querySelector<HTMLElement>('[role="switch"]') ?? null
const text = () => container.textContent ?? ''

async function tapPhoneSwitch() {
  await act(async () => phoneSwitch()?.click())
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

describe('the phone switch in notification settings', () => {
  it('stays hidden in an ordinary browser', async () => {
    await render()
    expect(phoneSwitch()).toBeNull()
    expect(text()).not.toContain('Notify this phone')
  })

  it('turns notifications on after the system allows them, and binds the phone', async () => {
    inApp({ status: 'granted', token: TOKEN })
    await render()
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('false')
    await tapPhoneSwitch()
    expect(registerPushDevice).toHaveBeenCalledWith({ data: { token: TOKEN } })
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('true')
  })

  it('stays off and says where to allow notifications when the phone refuses them', async () => {
    inApp({ status: 'denied' })
    await render()
    await tapPhoneSwitch()
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('false')
    expect(text()).toContain('turned off for STL Quest in this phone’s settings')
  })

  it('stays off and offers another try when the phone could not get a token this time', async () => {
    inApp({ status: 'failed' })
    await render()
    await tapPhoneSwitch()
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('false')
    expect(text()).toContain('could not turn notifications on just now')
  })

  it('stays on, with a notice, when turning off cannot reach the server', async () => {
    inApp({ status: 'granted', token: TOKEN })
    await render()
    await tapPhoneSwitch()
    unregisterPushDevice.mockRejectedValueOnce(new Error('offline'))
    await tapPhoneSwitch()
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('true')
    expect(text()).toContain('Notifications on this phone did not change')
  })

  it('turns off on screen when a visit finds notifications turned off in the phone’s settings', async () => {
    inApp({ status: 'granted', token: TOKEN })
    await render()
    await tapPhoneSwitch()
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('true')
    inApp({ status: 'denied' })
    await act(async () => refreshPush('user-1', registerPushDevice, unregisterPushDevice))
    expect(unregisterPushDevice).toHaveBeenCalledWith({ data: { token: TOKEN } })
    expect(phoneSwitch()?.getAttribute('aria-checked')).toBe('false')
  })

  it('stays hidden while an administrator impersonates the account', async () => {
    inApp({ status: 'granted', token: TOKEN })
    await render({ ...maker, impersonatedBy: 'admin-1' })
    expect(phoneSwitch()).toBeNull()
  })
})
