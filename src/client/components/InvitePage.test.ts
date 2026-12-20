import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const loader = vi.hoisted(() => ({ data: {} as Record<string, unknown> }))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useLoaderData: () => loader.data,
    useParams: () => ({ token: 'invite-token' }),
  }),
  redirect: () => new Error('redirect'),
  useHydrated: () => true,
}))
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { initialData: unknown }) => ({ data: options.initialData }),
}))
vi.mock('../../server/fns', () => ({
  acceptInvite: vi.fn(),
  acceptWorkspaceInvite: vi.fn(),
  beginProviderInvite: vi.fn(),
  inviteInfo: vi.fn(),
  switchWorkspace: vi.fn(),
}))
vi.mock('../authClient', () => ({ authClient: {} }))
vi.mock('../queries', () => ({ authCapabilitiesQuery: () => ({}) }))
vi.mock('./Brand', () => ({ AuthBrand: () => null }))

const { Route } = await import('../../routes/invite.$token')
const InvitePage = (Route as unknown as { component: FunctionComponent }).component

const render = (auth: { password: boolean; socialProviders: 'google'[] }, signedIn = false) => {
  loader.data = { valid: true, signedIn, auth: { ...auth, passwordReset: false, selfSignup: false } }
  return renderToStaticMarkup(createElement(InvitePage))
}
const note = 'This server offers no way to sign in here. Ask your administrator.'

describe('an invitation with no way to sign in', () => {
  // The app opening an invitation on a deployment with password sign-in off, while provider sign-in in the app is off.
  it('says so instead of showing an empty card', () => {
    expect(render({ password: false, socialProviders: [] })).toContain(note)
  })

  it.each([
    { password: true, socialProviders: [] },
    { password: false, socialProviders: ['google' as const] },
  ])('says nothing of it while there is a way to sign in (%o)', (auth) => {
    expect(render(auth)).not.toContain(note)
  })

  it('says nothing of it to someone already signed in, who joins with one button', () => {
    expect(render({ password: false, socialProviders: [] }, true)).not.toContain(note)
  })
})
