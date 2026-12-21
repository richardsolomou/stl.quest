// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Identity, WorkspaceRole } from '../../../core/types'
import { UsersPane } from './UsersPane'

const { updateWorkspaceMemberRole } = vi.hoisted(() => ({ updateWorkspaceMemberRole: vi.fn() }))

vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('../../../server/fns', () => ({
  removeWorkspaceMember: vi.fn(),
  updateMemberRequestVisibility: vi.fn(),
  updateWorkspaceMemberRole,
}))
vi.mock('../../workspace', () => ({ useWorkspaceSlug: () => 'northside' }))
vi.mock('../../queryState', () => ({ invalidateQueries: vi.fn(), retryQueries: vi.fn() }))
vi.mock('../../queries', () => ({
  usersQuery: (workspaceSlug: string) => ({ queryKey: ['users', workspaceSlug], queryFn: async () => members }),
  sessionQuery: (workspaceSlug: string) => ({ queryKey: ['session', workspaceSlug], queryFn: async () => session }),
  boardQuery: (workspaceSlug: string) => ({ queryKey: ['board', workspaceSlug], queryFn: async () => ({}) }),
}))
vi.mock('./WorkspaceInvites', () => ({ InviteDialog: () => null, PendingInvites: () => null }))
// The real popover, dialog, and select render into portals once opened; these stand-ins show their content in place.
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverTrigger: () => null,
  PopoverContent: ({ children }: { children: ReactNode }) => <div data-actions>{children}</div>,
}))
vi.mock('../DialogShell', () => ({
  DialogShell: ({ title, children }: { title: string; children: ReactNode }) => (
    <div data-dialog>
      <h2>{title}</h2>
      {children}
    </div>
  ),
}))
vi.mock('@/components/ui/select', async () => {
  const { createContext, useContext } = await import('react')
  const Choose = createContext<(value: string) => void>(() => undefined)
  return {
    Select: ({ value, onValueChange, children }: { value: string; onValueChange: (value: string) => void; children: ReactNode }) => (
      <Choose.Provider value={onValueChange}>
        <div data-select={value}>{children}</div>
      </Choose.Provider>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
    SelectItem: ({ value, children }: { value: string; children: ReactNode }) => {
      const choose = useContext(Choose)
      return (
        <button type="button" data-option={value} onClick={() => choose(value)}>
          {children}
        </button>
      )
    },
  }
})

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const member = (id: string, name: string, workspaceRole: string, role: Identity['role']) => ({
  id,
  name,
  email: `${id}@example.com`,
  role,
  // A release that stored a role this one does not know leaves it in the database as it was.
  workspaceRole: workspaceRole as WorkspaceRole,
  effectiveRequestVisibility: 'all' as const,
})

const me: Identity = { id: 'ada', name: 'Ada', email: 'ada@example.com', role: 'admin', workspaceRole: 'owner', workspaceId: 'w1' }
const members = [
  member('ada', 'Ada', 'owner', 'admin'),
  member('bo', 'Bo', 'admin', 'admin'),
  member('cy', 'Cy', 'member', 'requester'),
  member('di', 'Di', 'admin,member', 'requester'),
]
const session = { email: { workspaceConfigured: false } }

let root: Root | undefined
let container: HTMLElement

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  vi.clearAllMocks()
})

async function render() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  queryClient.setQueryData(['users', 'northside'], members)
  queryClient.setQueryData(['session', 'northside'], session)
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
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click())
const button = (scope: Element, text: string) => [...scope.querySelectorAll('button')].find((element) => element.textContent === text)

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

  it.each(['admin', 'member'] as const)('lets an owner reset an unknown stored role to %s', async (role) => {
    updateWorkspaceMemberRole.mockResolvedValue(undefined)
    await render()
    await click(button(row('Di'), 'Change role'))
    const dialog = container.querySelector('[data-dialog]') as HTMLElement
    expect(dialog.textContent).toContain('Member')
    expect(dialog.textContent).toContain('admin,member')

    await click(dialog.querySelector(`[data-option="${role}"]`))
    const save = button(dialog, 'Change role') as HTMLButtonElement
    expect(save.disabled).toBe(false)
    await click(save)

    expect(updateWorkspaceMemberRole).toHaveBeenCalledWith({ data: { workspaceSlug: 'northside', userId: 'di', role } })
  })

  it('keeps the save off while a known role is unchanged', async () => {
    await render()
    await click(button(row('Bo'), 'Change role'))
    const dialog = container.querySelector('[data-dialog]') as HTMLElement

    expect((button(dialog, 'Change role') as HTMLButtonElement).disabled).toBe(true)
    expect(dialog.textContent).not.toContain('Needs reset')
  })
})
