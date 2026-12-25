// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Identity } from '../../../core/types'
import { accountDeletionPreviewQuery } from '../../queries'
import { AccountDeletion } from './AccountDeletion'

const { posthog, deleteOwnAccount, getAccountDeletionPreview } = vi.hoisted(() => ({
  posthog: { reset: vi.fn() },
  deleteOwnAccount: vi.fn(),
  getAccountDeletionPreview: vi.fn(),
}))

vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('../../../server/fns', () => ({ deleteOwnAccount, getAccountDeletionPreview }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Preview = { deletedWorkspaces: string[]; blockingWorkspaces: string[]; lastSuperAdmin: boolean; cancelsSubscription: boolean }

const me = { email: 'Mia@example.com' } as Identity
const free: Preview = { deletedWorkspaces: ['Solo farm'], blockingWorkspaces: [], lastSuperAdmin: false, cancelsSubscription: false }

let root: Root | undefined
let container: HTMLDivElement

async function render(identity: Identity, preview: Preview, hosted = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(accountDeletionPreviewQuery().queryKey, preview)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root?.render(
      <QueryClientProvider client={client}>
        <AccountDeletion me={identity} hosted={hosted} />
      </QueryClientProvider>,
    ),
  )
}

const buttonNamed = (name: string) => [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === name)

async function openDialog() {
  await act(async () => buttonNamed('Delete account')?.click())
  const dialog = document.querySelector('[role="alertdialog"]')
  if (!dialog) throw new Error('The confirm dialog did not open')
  return dialog
}

async function typeEmail(value: string) {
  const input = document.querySelector<HTMLInputElement>('#delete-account-confirmation')
  if (!input) throw new Error('The email field is missing')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const confirmButton = (dialog: Element) =>
  [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Delete account')

let assign: ReturnType<typeof vi.fn<(url: string | URL) => void>>

beforeEach(() => {
  assign = vi.fn<(url: string | URL) => void>()
  vi.spyOn(window.location, 'assign').mockImplementation(assign)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('AccountDeletion', () => {
  it('names the shared workspaces that block deletion instead of offering the button', async () => {
    await render(me, { ...free, blockingWorkspaces: ['Owner farm', 'Club farm'] })

    expect(buttonNamed('Delete account')).toBeUndefined()
    expect(container.textContent).toContain('Owner farm and Club farm')
  })

  it.each([
    ['a self-hosted install', 'delete the other users', false, 'Delete the other users under Super admin → Users first.'],
    ['the hosted service', 'appoint another', true, 'Make someone else a super admin under Super admin → Users first.'],
  ])('asks the only super admin of %s to %s instead of offering the button', async (_, __, hosted, first) => {
    await render(me, { ...free, lastSuperAdmin: true }, hosted)

    expect(buttonNamed('Delete account')).toBeUndefined()
    expect(container.textContent).toContain('only super admin')
    expect(container.textContent).toContain(first)
  })

  it('offers no deletion while a super admin impersonates the account', async () => {
    await render({ ...me, impersonatedBy: 'admin-1' } as Identity, free)

    expect(buttonNamed('Delete account')).toBeUndefined()
    expect(container.textContent).toContain('Stop impersonating')
  })

  it('keeps Delete disabled until the account email is typed, ignoring case', async () => {
    await render(me, free)
    const dialog = await openDialog()

    expect(dialog.textContent).toContain('Solo farm')
    expect(dialog.textContent).not.toContain('paid plan')
    expect(confirmButton(dialog)?.disabled).toBe(true)

    await typeEmail('someone@example.com')
    expect(confirmButton(dialog)?.disabled).toBe(true)

    await typeEmail(' mia@EXAMPLE.com ')
    expect(confirmButton(dialog)?.disabled).toBe(false)
  })

  it('says a paid plan is cancelled, then signs out of analytics and leaves after deleting', async () => {
    deleteOwnAccount.mockResolvedValue({ deletedWorkspaceCount: 1 })
    await render(me, { ...free, cancelsSubscription: true })
    const dialog = await openDialog()

    expect(dialog.textContent).toContain('paid plan ends now')

    await typeEmail('mia@example.com')
    await act(async () => confirmButton(dialog)?.click())

    expect(deleteOwnAccount).toHaveBeenCalledTimes(1)
    expect(posthog.reset).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith('/')
  })
})
