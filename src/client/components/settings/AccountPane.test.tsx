import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Identity } from '../../../core/types'
import { AccountPane } from './AccountPane'

const { answers } = vi.hoisted(() => ({ answers: { methods: undefined as unknown } }))

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'account-methods' ? answers.methods : { auth: { password: true } },
  }),
}))
vi.mock('../../queries', () => ({
  sessionQuery: () => ({ queryKey: ['session'] }),
  accountMethodsQuery: () => ({ queryKey: ['account-methods'] }),
}))
// The pane's other sections load their own data; these tests read only its sign-in methods.
vi.mock('./AccountProfileForm', () => ({ AccountProfileForm: () => null }))
vi.mock('./AccountAppearance', () => ({ AccountAppearance: () => null }))
vi.mock('./AccountNotifications', () => ({ AccountNotifications: () => null }))
vi.mock('./AccountLanguage', () => ({ AccountLanguage: () => null }))
vi.mock('./AccountDeletion', () => ({ AccountDeletion: () => null }))

const owner: Identity = { id: 'user-1', email: 'owner@example.com', name: 'Owner', role: 'admin' }
const render = (methods: unknown) => {
  answers.methods = methods
  return renderToStaticMarkup(createElement(AccountPane, { me: owner }))
}
const passwordOnly = { linked: ['credential'], availableProviders: ['google'], oidcName: null, passwordAvailable: true }

describe('account sign-in methods', () => {
  it('offers to link a provider the server lists as linkable', () => {
    expect(render({ ...passwordOnly, linkableProviders: ['google'] })).toContain('Link Google')
  })

  it('offers no provider the server leaves out, as it does for the app while native sign-in is off', () => {
    expect(render({ ...passwordOnly, linkableProviders: [] })).not.toContain('Link Google')
  })

  it('offers nothing to link when a server from before linkable providers answers during a rollout', () => {
    const html = render(passwordOnly)

    expect(html).toContain('Change password')
    expect(html).not.toContain('Link Google')
  })
})
