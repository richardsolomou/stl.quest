// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Identity, WorkspaceRole } from '../../../core/types'
import { workspaceAccess } from '../../../core/workspaces'
import { UsersPane } from './UsersPane'

const { server } = vi.hoisted(() => ({
  server: { members: [] as Array<Identity & { effectiveRequestVisibility: 'all' }> },
}))

// Stands in for the server function: it takes only the roles its validator takes, and stores the new role.
async function updateWorkspaceMemberRole({ data }: { data: { workspaceSlug: string; userId: string; role: string } }) {
  if (data.role !== 'admin' && data.role !== 'member') throw new Error('invalid role')
  server.members = server.members.map((member) =>
    member.id === data.userId ? { ...member, workspaceRole: data.role as WorkspaceRole, role: workspaceAccess(data.role) } : member,
  )
}

vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('../../../server/fns', () => ({
  removeWorkspaceMember: vi.fn(),
  updateMemberRequestVisibility: vi.fn(),
  updateWorkspaceMemberRole: (input: { data: { workspaceSlug: string; userId: string; role: string } }) => updateWorkspaceMemberRole(input),
}))
vi.mock('../../workspace', () => ({ useWorkspaceSlug: () => 'northside' }))
vi.mock('../../queries', () => ({
  usersQuery: (workspaceSlug: string) => ({ queryKey: ['users', workspaceSlug], queryFn: async () => server.members }),
  sessionQuery: (workspaceSlug: string) => ({
    queryKey: ['session', workspaceSlug],
    queryFn: async () => ({ email: { workspaceConfigured: false } }),
  }),
  boardQuery: (workspaceSlug: string) => ({ queryKey: ['board', workspaceSlug], queryFn: async () => ({}) }),
}))
vi.mock('./WorkspaceInvites', () => ({ InviteDialog: () => null, PendingInvites: () => null }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const member = (id: string, name: string, workspaceRole: string) => ({
  id,
  name,
  email: `${id}@example.com`,
  role: workspaceAccess(workspaceRole),
  // A release that stored a role this one does not know leaves it in the database as it was.
  workspaceRole: workspaceRole as WorkspaceRole,
  effectiveRequestVisibility: 'all' as const,
})

const me: Identity = { id: 'ada', name: 'Ada', email: 'ada@example.com', role: 'admin', workspaceRole: 'owner', workspaceId: 'w1' }

let root: Root | undefined
let container: HTMLElement

beforeEach(() => {
  server.members = [
    member('ada', 'Ada', 'owner'),
    member('bo', 'Bo', 'admin'),
    member('cy', 'Cy', 'member'),
    member('di', 'Di', 'admin,member'),
  ]
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  document.body.innerHTML = ''
})

async function render() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(['users', 'northside'], server.members)
  queryClient.setQueryData(['session', 'northside'], { email: { workspaceConfigured: false } })
  await act(async () =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <UsersPane me={me} />
      </QueryClientProvider>,
    ),
  )
}

const row = (name: string) =>
  [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('td')?.textContent?.includes(name)) as HTMLElement
const roleColumn = () => [...container.querySelectorAll('thead th')].findIndex((th) => th.textContent?.includes('Role'))
const roleCell = (name: string) => row(name).querySelectorAll('td')[roleColumn()] as HTMLElement
const byText = (selector: string, text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLElement>(selector)].find((element) => element.textContent?.trim() === text)
const press = (element: Element | null | undefined) =>
  act(async () => {
    if (!element) throw new Error('nothing to press')
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'])
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
    ;(element as HTMLElement).click()
  })
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')

async function openRoleDialog(name: string) {
  await press(document.querySelector(`[aria-label="Actions for ${name}"]`))
  await press(byText('button', 'Change role'))
  const opened = dialog()
  if (!opened) throw new Error('the change role dialog did not open')
  return opened
}

describe('UsersPane roles', () => {
  it('shows each member the access the server gives their stored role', async () => {
    await render()

    expect(roleCell('Ada').textContent).toBe('Admin')
    expect(roleCell('Bo').textContent).toBe('Admin')
    expect(roleCell('Cy').textContent).toBe('Member')
    expect(roleCell('Di').textContent).toContain('Member')
    expect(roleCell('Di').textContent).not.toContain('Admin')
  })

  it('marks a stored role this release does not know as needing a reset', async () => {
    await render()

    expect(roleCell('Di').textContent).toContain('Needs reset')
    // The role column is hidden on a narrow table, so the name cell carries the marker there.
    expect(row('Di').querySelector('td')?.textContent).toContain('Needs reset')
    for (const name of ['Ada', 'Bo', 'Cy']) expect(row(name).textContent).not.toContain('Needs reset')
  })

  it.each([
    ['Admin', 'Admin'],
    ['Member', 'Member'],
  ])('lets an owner reset an unknown stored role to %s', async (option, shown) => {
    await render()
    const opened = await openRoleDialog('Di')
    expect(opened.textContent).toContain('admin,member')

    await press(opened.querySelector('[aria-label="Role for Di"]'))
    await press(byText('[role="option"]', option))
    await press(byText('button', 'Change role', opened))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(dialog()).toBeNull()
    expect(roleCell('Di').textContent).toBe(shown)
    expect(row('Di').textContent).not.toContain('Needs reset')
  })

  it('keeps the save off while a known role is unchanged', async () => {
    await render()
    const opened = await openRoleDialog('Bo')

    expect((byText('button', 'Change role', opened) as HTMLButtonElement).disabled).toBe(true)
    expect(opened.textContent).not.toContain('not one this version knows')
  })
})
