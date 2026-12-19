// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiToken } from '../../../core/apiTokens'
import { ApiPane } from './ApiPane'

const { revokeApiToken } = vi.hoisted(() => ({ revokeApiToken: vi.fn() }))

vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('../../../server/fns', () => ({ createApiToken: vi.fn(), revokeApiToken }))
vi.mock('../../workspace', () => ({ useWorkspaceSlug: () => 'northside' }))
vi.mock('../../queryState', () => ({ invalidateQueries: vi.fn() }))
vi.mock('../../queries', () => ({
  apiTokensQuery: (workspaceSlug: string) => ({
    queryKey: ['apiTokens', workspaceSlug],
    queryFn: async () => view,
  }),
}))
// The real dialog renders into a portal; this stand-in shows what it is told to show.
vi.mock('../ConfirmDialog', () => ({
  ConfirmDialog: ({ open, title, onConfirm }: { open: boolean; title: string; onConfirm: () => void }) => (
    <div data-confirm={open ? 'open' : 'closed'}>
      <span data-confirm-title>{title}</span>
      <button type="button" data-confirm-ok onClick={onConfirm}>
        Confirm
      </button>
    </div>
  ),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const token: ApiToken = { id: 'token-1', name: 'Agent', scope: 'write', createdAt: 0, createdBy: { id: 'user-1', name: 'Jordan' } }

const view = { tokens: [token], apiUrl: 'https://print.example/api/v1' }

let root: Root | undefined
let container: HTMLElement

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.clearAllMocks()
})

async function render() {
  container = document.createElement('div')
  root = createRoot(container)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  queryClient.setQueryData(['apiTokens', 'northside'], view)
  await act(async () =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <ApiPane />
      </QueryClientProvider>,
    ),
  )
}

const dialog = () => container.querySelector('[data-confirm]') as HTMLElement
const click = (element: Element | null) => act(async () => (element as HTMLElement).click())

describe('ApiPane revoke', () => {
  it('keeps the token name in the dialog title while it closes after a revoke', async () => {
    revokeApiToken.mockResolvedValue(undefined)
    await render()
    const revokeButton = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Revoke')
    await click(revokeButton ?? null)
    expect(dialog().dataset.confirm).toBe('open')
    expect(dialog().textContent).toContain('Agent')

    await click(container.querySelector('[data-confirm-ok]'))

    expect(revokeApiToken.mock.calls[0]?.[0]).toEqual({ data: { workspaceSlug: 'northside', id: 'token-1' } })
    expect(dialog().dataset.confirm).toBe('closed')
    expect(dialog().textContent).toContain('Agent')
  })
})
