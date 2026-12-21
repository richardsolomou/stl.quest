// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminAccountDetails, AdminWorkspaceDetails, AdminWorkspaceMember } from '../../../core/admin'
import type { Account, Identity, WorkspaceRole } from '../../../core/types'
import { SuperAdminRemoveMemberDialog } from './SuperAdminRemoveMemberDialog'
import { SuperAdminUserDetailDialog } from './SuperAdminUserDetailDialog'
import { SuperAdminWorkspaceDialog } from './SuperAdminWorkspaceDialog'

vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('../../../server/fns', () => ({ addAdminWorkspaceMember: vi.fn(), removeAdminWorkspaceMember: vi.fn() }))
vi.mock('../../queries', () => ({
  accountsQuery: () => ({ queryKey: ['accounts'], queryFn: async () => [] }),
  adminAccountQuery: (id: string) => ({ queryKey: ['admin-account', id], queryFn: async () => undefined }),
  adminWorkspaceQuery: (id: string) => ({ queryKey: ['admin-workspace', id], queryFn: async () => undefined }),
  sessionQuery: () => ({ queryKey: ['session', undefined], queryFn: async () => ({}) }),
}))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A release that stored a role this one does not know leaves it in the database as it was.
const unknownRole = 'admin,member' as WorkspaceRole

const me: Identity = { id: 'sam', name: 'Sam', email: 'sam@example.com', role: 'admin', superAdmin: true }
const di: AdminWorkspaceMember = { id: 'di', name: 'Di', email: 'di@example.com', role: unknownRole }
const workspace: AdminWorkspaceDetails = {
  id: 'w1',
  name: 'Northside',
  slug: 'northside',
  createdAt: 0,
  personal: false,
  owners: [],
  memberCount: 3,
  requestCount: 0,
  copyCount: 0,
  printerCount: 0,
  storageConfigured: true,
  activeJobCount: 0,
  failedJobCount: 0,
  members: [
    { id: 'ada', name: 'Ada', email: 'ada@example.com', role: 'owner' },
    { id: 'bo', name: 'Bo', email: 'bo@example.com', role: 'admin' },
    di,
  ],
}
const account: AdminAccountDetails = {
  id: 'di',
  name: 'Di',
  email: 'di@example.com',
  role: 'requester',
  createdAt: 0,
  updatedAt: 0,
  workspaceCount: 2,
  emailVerified: true,
  twoFactorEnabled: false,
  authProviders: [],
  workspaces: [
    { id: 'w1', name: 'Northside', slug: 'northside', role: unknownRole },
    { id: 'w2', name: 'Southside', slug: 'southside', role: 'admin' },
  ],
}

let root: Root | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
})

async function render(node: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  queryClient.setQueryData(['admin-workspace', workspace.id], workspace)
  queryClient.setQueryData(['admin-account', account.id], account)
  queryClient.setQueryData(['session', undefined], { identity: me })
  queryClient.setQueryData(['accounts'], [])
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>))
}

const badges = (scope: ParentNode) => [...scope.querySelectorAll('[data-slot="badge"]')].map((badge) => badge.textContent?.trim())
/** The smallest element holding the name, so each row's badges stay apart from the others'. */
const rowOf = (name: string) => {
  const label = [...document.querySelectorAll('p')].find((element) => element.textContent === name)
  let row = label?.parentElement
  while (row && !row.querySelector('[data-slot="badge"]')) row = row.parentElement
  if (!row) throw new Error(`no row for ${name}`)
  return row
}

describe('super admin role badges', () => {
  it('shows a member with an unknown stored role in a workspace as a member who needs a reset', async () => {
    await render(<SuperAdminWorkspaceDialog workspace={workspace} onDone={() => {}} />)

    expect(badges(rowOf('Di'))).toEqual(['Member', 'Needs reset'])
    expect(badges(rowOf('Ada'))).toEqual(['Owner'])
    expect(badges(rowOf('Bo'))).toEqual(['Admin'])
    expect(badges(document)).not.toContain('')
  })

  it('shows a workspace where the account has an unknown stored role as member access that needs a reset', async () => {
    await render(<SuperAdminUserDetailDialog user={account as Account} hosted={false} onDone={() => {}} />)

    expect(badges(rowOf('Northside'))).toEqual(['Member', 'Needs reset'])
    expect(badges(rowOf('Southside'))).toEqual(['Admin'])
    expect(badges(document)).not.toContain('')
  })

  it('names an unknown stored role as a member who needs a reset when removing them', async () => {
    await render(<SuperAdminRemoveMemberDialog workspaceId={workspace.id} member={di} onDone={() => {}} />)

    const dialog = document.querySelector('[role="alertdialog"]')
    if (!dialog) throw new Error('the remove dialog did not open')
    expect(badges(dialog)).toEqual(['Member', 'Needs reset'])
  })
})
