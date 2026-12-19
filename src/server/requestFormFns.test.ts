import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '../adapters/email'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, PRICE_CALCULATOR_SETTING } from '../core/priceCalculator'
import { DEFAULT_REQUEST_FORM_SETTINGS, REQUEST_FORM_SETTING } from '../core/requestForm'

// Each server function runs its validator and handler as Start would, for the request the test sets.
const { current } = vi.hoisted(() => ({ current: { request: undefined as Request | undefined } }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRequest: () => current.request,
}))
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: () => {
    let schema: { parse: (input: unknown) => unknown } | undefined
    const chain = {
      validator: (next: typeof schema) => ((schema = next), chain),
      handler:
        (handler: (input: { data: unknown }) => unknown) =>
        ({ data }: { data?: unknown } = {}) =>
          handler({ data: schema ? schema.parse(data) : data }),
    }
    return chain
  },
}))

const cookies = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')

// Each test starts the whole application.
describe('the request form server functions', { timeout: 30_000 }, () => {
  let temporary: string

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-request-form-fns-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()
  })

  afterEach(async () => {
    current.request = undefined
    vi.unstubAllEnvs()
    delete process.env.DATA_DIR
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  /** A workspace with its form open, its owner signed in on the request the server functions read, and an inbox. */
  async function openForm() {
    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const cookie = cookies(signup.headers)
    const context = await instance.workspace(new Headers({ cookie }))
    vi.stubEnv('BETTER_AUTH_URL', 'http://print.test')
    await context.repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true })
    await context.repository.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
    const inbox: EmailMessage[] = []
    instance.emailDelivery = { send: async (message) => void inbox.push(message), verify: async () => undefined }
    current.request = new Request('http://print.test/_serverFn/request-form', {
      method: 'POST',
      headers: { cookie, origin: 'http://print.test', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '203.0.113.7' },
    })
    return { slug: context.workspace.slug, inbox, fns: await import('./fns') }
  }

  it('gives back only the captcha’s site key, to the settings and to the public form, and forgets both keys on removal', async () => {
    const { slug, fns } = await openForm()

    await fns.saveRequestFormCaptchaKeys({ data: { workspaceSlug: slug, siteKey: 'site-key', secretKey: 'secret-key' } })

    expect(await fns.getRequestFormCaptcha({ data: { workspaceSlug: slug } })).toEqual({ siteKey: 'site-key' })
    expect(await fns.getPublicRequestForm({ data: { workspaceSlug: slug } })).toMatchObject({ captchaSiteKey: 'site-key' })
    expect(JSON.stringify(await fns.getPublicRequestForm({ data: { workspaceSlug: slug } }))).not.toContain('secret-key')

    await fns.removeRequestFormCaptcha({ data: { workspaceSlug: slug } })

    expect(await fns.getRequestFormCaptcha({ data: { workspaceSlug: slug } })).toBeNull()
    expect(await fns.getPublicRequestForm({ data: { workspaceSlug: slug } })).toMatchObject({ captchaSiteKey: null })
  })

  it('confirms a request once through its link, and answers false for a used link', async () => {
    const { slug, inbox, fns } = await openForm()
    const contact = { name: 'Ada', email: 'ada@example.com' }

    await fns.submitPublicRequest({
      data: { workspaceSlug: slug, model: { sourceUrl: 'https://models.example/hook' }, printType: 'filament', quantity: 1, contact },
    })
    const token = /\/confirm\/([^\s"<]+)/.exec(inbox[0]!.text)![1]!

    expect(await fns.getPublicRequestConfirmation({ data: { token } })).toMatchObject({ workspaceName: expect.any(String) })
    expect(await fns.confirmPublicRequest({ data: { token } })).toEqual({ confirmed: true })
    expect(await fns.confirmPublicRequest({ data: { token } })).toEqual({ confirmed: false })
    expect(await fns.getPublicRequestConfirmation({ data: { token } })).toBeNull()
  })
})
