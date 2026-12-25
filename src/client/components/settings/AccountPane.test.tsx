// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Identity } from '../../../core/types'
import { AccountPane } from './AccountPane'

const { answers, askShellToLink, linkSocial } = vi.hoisted(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  return {
    answers: { methods: undefined as unknown },
    askShellToLink: vi.fn<(provider: string, next: string) => Promise<boolean>>(),
    linkSocial: vi.fn(),
  }
})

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
vi.mock('../../../server/fns', () => ({}))
vi.mock('../../nativeAuth', () => ({ askShellToLink }))
vi.mock('../../authClient', () => ({ authClient: { linkSocial } }))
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

describe('linking a provider', () => {
  afterEach(() => void vi.resetAllMocks())

  /** Clicks Link Google on the account page and gives back what the page then says. */
  async function linkGoogle() {
    answers.methods = { ...passwordOnly, linkableProviders: ['google'] }
    const container = document.createElement('div')
    const root = createRoot(container)
    await act(async () => root.render(createElement(AccountPane, { me: owner })))
    const link = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Link Google')
    await act(async () => link?.click())
    const text = container.textContent
    await act(async () => root.unmount())
    return text
  }

  it('leaves it to a shell that takes the link', async () => {
    askShellToLink.mockResolvedValue(true)

    await linkGoogle()

    expect([askShellToLink.mock.calls, linkSocial.mock.calls]).toEqual([[['google', '/account']], []])
  })

  it('redirects an ordinary browser to the provider', async () => {
    askShellToLink.mockResolvedValue(false)

    await linkGoogle()

    expect(linkSocial.mock.calls).toEqual([[{ provider: 'google', callbackURL: '/account', errorCallbackURL: '/account' }]])
  })

  it('says the provider was not linked when the shell could not be asked, and redirects nowhere', async () => {
    askShellToLink.mockRejectedValue(new Error('native_sign_in_off'))

    const text = await linkGoogle()

    expect(text).toContain('Google was not linked')
    expect(text).not.toContain('native_sign_in_off')
    expect(linkSocial).not.toHaveBeenCalled()
  })
})
