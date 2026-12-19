// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicRequestFormView } from '../queries'
import { PublicRequestForm } from './PublicRequestForm'

const { submitPublicRequest } = vi.hoisted(() => ({ submitPublicRequest: vi.fn() }))
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('../../server/fns', () => ({ submitPublicRequest }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const form: PublicRequestFormView = {
  workspaceName: 'Shop farm',
  formToken: 'token',
  printTypes: ['filament'],
  showPrices: false,
  captchaSiteKey: null,
  materials: [{ id: 'pla', printType: 'filament', name: 'PLA' }],
  priceNote: '',
  accentColor: '',
}

let root: Root | undefined
let container: HTMLDivElement

async function open(view: Partial<PublicRequestFormView> = {}) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <PublicRequestForm workspaceSlug="shop-farm" form={{ ...form, ...view }} />
      </QueryClientProvider>,
    ),
  )
}

const field = <T extends HTMLElement = HTMLInputElement>(selector: string) => container.querySelector<T>(selector)!
const button = (text: string) => [...container.querySelectorAll('button')].find((element) => element.textContent?.includes(text))!

async function type(selector: string, value: string) {
  const input = field<HTMLInputElement | HTMLTextAreaElement>(selector)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function click(element: HTMLElement) {
  await act(async () => element.click())
}

/** Fills in a link to a model and the visitor's details. */
async function fillIn({ name = 'Ada', email = 'ada@example.com' } = {}) {
  await click(button('A link'))
  await type('#public-request-source', 'https://models.example/hook')
  await type('#public-request-name', name)
  await type('#public-request-email', email)
}

const send = async () => {
  await act(async () => field<HTMLFormElement>('form').requestSubmit())
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  vi.clearAllMocks()
  delete window.turnstile
})

describe('sending the public request form', () => {
  it('sends a linked model with the choices and details, then says where to confirm it', async () => {
    submitPublicRequest.mockResolvedValue({ status: 'submitted', confirmation: 'sent' })
    await open()
    // The form starts on an upload; the link field shows once the visitor picks a link.
    expect(container.querySelector('#public-request-source')).toBeNull()
    await fillIn()
    await type('#public-request-notes', '  Matte, please. ')

    await send()

    expect(submitPublicRequest).toHaveBeenCalledWith({
      data: {
        workspaceSlug: 'shop-farm',
        model: { sourceUrl: 'https://models.example/hook' },
        printType: 'filament',
        materialId: 'pla',
        quantity: 1,
        notes: 'Matte, please.',
        contact: { name: 'Ada', email: 'ada@example.com' },
        website: undefined,
        captchaToken: undefined,
      },
    })
    expect(container.textContent).toContain('Request sent')
    expect(container.textContent).toContain('Check ada@example.com')
    expect(container.querySelector('form')).toBeNull()
  })

  it('tells a visitor no email could reach that the workspace has the request, and starts a fresh form on request', async () => {
    submitPublicRequest.mockResolvedValue({ status: 'submitted', confirmation: 'unavailable' })
    await open()
    await fillIn()
    await send()

    expect(container.textContent).toContain('Shop farm has your request')
    await click(button('Send another request'))
    expect(field('#public-request-name').value).toBe('')
  })

  it('explains each refusal and keeps what the visitor typed', async () => {
    await open()
    await fillIn()
    for (const [answer, message] of [
      [{ status: 'unconfirmed' }, 'Confirm the request you sent before'],
      [{ status: 'dailyLimit' }, 'Shop farm is taking no more requests today'],
      [{ status: 'rate-limited', retryAfterSeconds: 42 }, 'Try again in 42 seconds'],
    ] as const) {
      submitPublicRequest.mockResolvedValueOnce(answer)
      await send()
      expect(container.textContent).toContain(message)
    }
    submitPublicRequest.mockRejectedValueOnce(new Error('This material is not offered.'))
    await send()
    expect(container.textContent).toContain('This material is not offered.')
    expect(field('#public-request-email').value).toBe('ada@example.com')
  })

  it('asks for a name and an address before sending anything', async () => {
    await open()
    await fillIn({ email: 'not an address' })

    await send()

    expect(submitPublicRequest).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Enter your name and an email address.')
  })

  it('refuses a link that is not a web address before sending it', async () => {
    await open()
    await fillIn()
    await type('#public-request-source', 'javascript:alert(1)')

    await send()

    expect(submitPublicRequest).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Enter a web address')
  })

  it('keeps the honeypot out of sight and out of the tab order', async () => {
    await open()

    const honeypot = field('#public-request-website')
    expect(honeypot.tabIndex).toBe(-1)
    expect(honeypot.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('sends what a bot typed into the honeypot, so the server can drop it', async () => {
    submitPublicRequest.mockResolvedValue({ status: 'submitted', confirmation: 'sent' })
    await open()
    await fillIn()
    await type('#public-request-website', 'https://spam.example')

    await send()

    expect(submitPublicRequest).toHaveBeenCalledWith({ data: expect.objectContaining({ website: 'https://spam.example' }) })
  })

  it('waits for the captcha, sends its token, and asks for a new check after each attempt', async () => {
    const renders: string[] = []
    window.turnstile = {
      render: (_element, options) => {
        renders.push(options.sitekey)
        options.callback(`token-${renders.length}`)
        return `widget-${renders.length}`
      },
      remove: vi.fn(),
    }
    submitPublicRequest.mockResolvedValue({ status: 'captcha' })
    await open({ captchaSiteKey: 'site-key' })
    await fillIn()

    await send()

    expect(submitPublicRequest).toHaveBeenCalledWith({ data: expect.objectContaining({ captchaToken: 'token-1' }) })
    expect(container.textContent).toContain('Complete the check above')
    expect(renders).toEqual(['site-key', 'site-key'])
    expect(window.turnstile.remove).toHaveBeenCalledWith('widget-1')
  })

  it('shows prices only when the workspace shows them', async () => {
    await open()
    expect(container.textContent).not.toContain('see what printing it would cost')
    await act(async () => root?.unmount())
    await open({ showPrices: true })
    expect(container.textContent).toContain('see what printing it would cost')
  })
})
