// @vitest-environment happy-dom
import { act, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const token = 'a'.repeat(43)
const { confirmPublicRequest, getPublicRequestConfirmation } = vi.hoisted(() => ({
  confirmPublicRequest: vi.fn(),
  getPublicRequestConfirmation: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('../server/fns', () => ({ confirmPublicRequest, getPublicRequestConfirmation }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    options,
    useParams: () => ({ token }),
    useLoaderData: () => ({ confirmation: { workspaceName: 'Shop farm' } }),
  }),
  notFound: () => new Error('not found'),
}))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type RouteOptions = {
  loader: (input: { params: { token: string } }) => Promise<unknown>
  component: ComponentType
}

let root: Root | undefined
let container: HTMLDivElement

async function open() {
  const { Route } = await import('../routes/confirm.$token')
  const { component: Page } = (Route as unknown as { options: RouteOptions }).options
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<Page />))
}

const button = () => container.querySelector('button')!

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container?.remove()
  vi.clearAllMocks()
})

describe('the confirmation page', () => {
  it('confirms only when the contact presses the button, since mail scanners open links too', async () => {
    confirmPublicRequest.mockResolvedValue({ confirmed: true })
    await open()

    expect(container.textContent).toContain('Confirm your email address so Shop farm takes your print request.')
    expect(confirmPublicRequest).not.toHaveBeenCalled()
    await act(async () => button().click())

    expect(confirmPublicRequest).toHaveBeenCalledWith({ data: { token } })
    expect(container.textContent).toContain('Request confirmed')
    expect(container.textContent).toContain('Shop farm will get back to you by email.')
    expect(container.querySelector('button')).toBeNull()
  })

  it('says the link is gone once it was used, and lets the contact try again after a failure', async () => {
    confirmPublicRequest.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ confirmed: false })
    await open()

    await act(async () => button().click())
    expect(container.textContent).toContain('Could not confirm the request. Try again.')
    await act(async () => button().click())

    expect(container.textContent).toContain('Link not available')
    expect(container.textContent).toContain('This link was already used or does not exist.')
  })

  it('opens no page for a malformed or unknown link', async () => {
    const { Route } = await import('../routes/confirm.$token')
    const { loader } = (Route as unknown as { options: RouteOptions }).options

    await expect(loader({ params: { token: 'short' } })).rejects.toThrow('not found')
    expect(getPublicRequestConfirmation).not.toHaveBeenCalled()
    getPublicRequestConfirmation.mockResolvedValue(null)
    await expect(loader({ params: { token } })).rejects.toThrow('not found')
    getPublicRequestConfirmation.mockResolvedValue({ workspaceName: 'Shop farm' })
    await expect(loader({ params: { token } })).resolves.toEqual({ confirmation: { workspaceName: 'Shop farm' } })
    expect(getPublicRequestConfirmation).toHaveBeenLastCalledWith({ data: { token } })
  })
})
