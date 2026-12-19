// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativePush } from './NativePush'

const { posthog, switchWorkspace, registerPushDevice, reloadAfterWorkspaceChange } = vi.hoisted(() => ({
  posthog: { capture: vi.fn() },
  switchWorkspace: vi.fn(),
  registerPushDevice: vi.fn(),
  reloadAfterWorkspaceChange: vi.fn(),
}))

vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('../../server/fns', () => ({ switchWorkspace, registerPushDevice }))
vi.mock('../workspace', () => ({ reloadAfterWorkspaceChange }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined

async function openAt(search: string, workspaceId: string) {
  window.history.replaceState(null, '', `/${search}`)
  root = createRoot(document.createElement('div'))
  await act(async () => root?.render(<NativePush userId="user-1" workspaceId={workspaceId} />))
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.clearAllMocks()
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
    expect(reloadAfterWorkspaceChange).toHaveBeenCalledOnce()
  })

  it('counts nothing and stays put when the server refuses the workspace', async () => {
    switchWorkspace.mockRejectedValue(new Response(null, { status: 403 }))
    await openAt('?workspace=ws-gone', 'ws-1')
    expect([posthog.capture.mock.calls, reloadAfterWorkspaceChange.mock.calls]).toEqual([[], []])
    expect(window.location.search).toBe('')
  })

  it('does nothing on an ordinary visit', async () => {
    await openAt('?q=benchy', 'ws-1')
    expect([posthog.capture.mock.calls, switchWorkspace.mock.calls, window.location.search]).toEqual([[], [], '?q=benchy'])
  })
})
