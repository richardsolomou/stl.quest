// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeUserAgent } from '../../contracts/nativeBridge'
import { WORKSPACE_CHANGED_KEY } from '../workspace'
import { NativePush } from './NativePush'

const { posthog, switchWorkspace, registerPushDevice, unregisterPushDevice } = vi.hoisted(() => ({
  posthog: { capture: vi.fn() },
  switchWorkspace: vi.fn(),
  registerPushDevice: vi.fn(),
  unregisterPushDevice: vi.fn(),
}))

vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('../../server/fns', () => ({ switchWorkspace, registerPushDevice, unregisterPushDevice }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let navigations: string[] = []
const browserAgent = navigator.userAgent

/** Opens the page at `path` inside the app shell with `push`, or in an ordinary browser. */
async function openAt(path: string, workspaceId: string, where: 'app' | 'browser' = 'app') {
  if (where === 'app') {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['push'] })}`,
    )
    window.ReactNativeWebView = { postMessage: () => undefined }
  }
  vi.spyOn(window.location, 'assign').mockImplementation((url) => void navigations.push(String(url)))
  window.history.replaceState(null, '', path.startsWith('?') ? `/${path}` : path)
  root = createRoot(document.createElement('div'))
  await act(async () => root?.render(<NativePush userId="user-1" workspaceId={workspaceId} />))
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.restoreAllMocks()
  vi.clearAllMocks()
  delete window.ReactNativeWebView
  localStorage.clear()
  navigations = []
  window.history.replaceState(null, '', '/')
})

describe('opening the app from a print-ready notification', () => {
  it('counts the open in the workspace already showing and clears the destination', async () => {
    await openAt('?workspace=ws-1', 'ws-1')
    expect(posthog.capture.mock.calls).toEqual([['print_ready_push_opened', { switched_workspace: false }]])
    expect([window.location.search, switchWorkspace.mock.calls.length]).toEqual(['', 0])
  })

  it('switches to the named workspace, counts the open once the switch succeeds, then reloads into it', async () => {
    switchWorkspace.mockResolvedValue({ ok: true })
    await openAt('?workspace=ws-2', 'ws-1')
    expect(switchWorkspace.mock.calls).toEqual([[{ data: { workspaceId: 'ws-2' } }]])
    expect(posthog.capture.mock.calls).toEqual([['print_ready_push_opened', { switched_workspace: true }]])
    expect([localStorage.getItem(WORKSPACE_CHANGED_KEY) !== null, navigations]).toEqual([true, ['/']])
  })

  it('counts nothing and stays put when the server refuses the workspace', async () => {
    switchWorkspace.mockRejectedValue(new Response(null, { status: 403 }))
    await openAt('?workspace=ws-gone', 'ws-1')
    expect([posthog.capture.mock.calls, localStorage.getItem(WORKSPACE_CHANGED_KEY), navigations]).toEqual([[], null, []])
    expect(window.location.search).toBe('')
  })

  it('does nothing on an ordinary visit', async () => {
    await openAt('?q=benchy', 'ws-1')
    expect([posthog.capture.mock.calls, switchWorkspace.mock.calls, window.location.search]).toEqual([[], [], '?q=benchy'])
  })

  it('ignores a workspace link opened in an ordinary browser, so a link alone can never switch workspaces', async () => {
    await openAt('?workspace=ws-2', 'ws-1', 'browser')
    expect([posthog.capture.mock.calls, switchWorkspace.mock.calls, window.location.search]).toEqual([[], [], '?workspace=ws-2'])
  })

  it('ignores the query on any page but the app’s first, where notifications open', async () => {
    await openAt('/settings/account?workspace=ws-2', 'ws-1')
    expect([posthog.capture.mock.calls, switchWorkspace.mock.calls, window.location.pathname]).toEqual([[], [], '/settings/account'])
  })
})
