import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boxStl } from '../../e2e/fixtures/stl'
import type { EmailMessage } from '../adapters/email'
import { PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../core/priceCalculator'
import { DEFAULT_REQUEST_FORM_SETTINGS, PUBLIC_FORM_TOKEN_HEADER, REQUEST_FORM_SETTING } from '../core/requestForm'

function cookies(headers: Headers) {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

const sameOrigin = { origin: 'http://print.test', 'sec-fetch-site': 'same-origin' }
const contact = { name: 'Ada', email: 'ada@example.com' }
const linked = { model: { sourceUrl: 'https://models.example/hook' }, printType: 'filament' as const, quantity: 1, contact }

// Each test starts the whole application.
describe('submitting the public form', { timeout: 30_000 }, () => {
  let temporary: string
  let address = 0

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-public-submit-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    delete process.env.DATA_DIR
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  /** A workspace with its form open at a configured address, a fresh visitor address, an inbox, and a verifier the test chooses. */
  async function openForm() {
    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const context = await instance.workspace(new Headers({ cookie: cookies(signup.headers) }))
    vi.stubEnv('BETTER_AUTH_URL', 'http://print.test')
    await context.repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true })
    await context.repository.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
    const inbox: EmailMessage[] = []
    instance.emailDelivery = { send: async (message) => void inbox.push(message), verify: async () => undefined }
    const { submitPublicFormRequest } = await import('./publicSubmissions')
    address++
    const visitor = `203.0.113.${address}`
    const request = (from = visitor, headers: Record<string, string> = {}) =>
      new Request('http://print.test/_serverFn/submit', {
        method: 'POST',
        headers: { ...sameOrigin, 'x-forwarded-for': from, ...headers },
      })
    const submit = (
      input: Partial<Parameters<typeof submitPublicFormRequest>[2]> = {},
      options: Parameters<typeof submitPublicFormRequest>[3] = {},
      from?: string,
      headers?: Record<string, string>,
    ) => submitPublicFormRequest(instance, request(from, headers), { workspaceSlug: context.workspace.slug, ...linked, ...input }, options)
    return { instance, context, inbox, submit }
  }

  it('takes a request with a model the visitor uploaded, and emails a link to confirm it', async () => {
    const { instance, context, inbox, submit } = await openForm()
    const { handlePublicUpload } = await import('./publicUploads')
    const bytes = boxStl('bracket', 40, 30, 20)
    const headers = {
      ...sameOrigin,
      'tus-resumable': '1.0.0',
      'x-forwarded-for': '198.51.100.1',
      [PUBLIC_FORM_TOKEN_HEADER]: instance.signPublicFormToken(context.workspace.id),
    }
    const created = await handlePublicUpload(
      new Request('http://print.test/api/public-upload', {
        method: 'POST',
        headers: {
          ...headers,
          'upload-length': String(bytes.length),
          'upload-metadata': `filename ${Buffer.from('bracket.stl').toString('base64')}`,
        },
      }),
    )
    const location = created.headers.get('location')!
    await handlePublicUpload(
      new Request(`http://print.test${location}`, {
        method: 'PATCH',
        headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0' },
        body: Buffer.from(bytes),
      }),
    )
    const uploadId = location.split('/').at(-1)!

    expect(await submit({ model: { uploadId } })).toEqual({ status: 'submitted', confirmation: 'sent' })

    const [request] = await context.repository.listRequests()
    expect(request).toMatchObject({ name: 'bracket', fileName: 'bracket.stl', intake: 'public_form', contactConfirmed: false })
    expect(request.quote).toMatchObject({ currency: expect.any(String), total: expect.any(Number), quantity: 1 })
    expect((await context.assets.stat(request.filePath!))?.size).toBe(bytes.length)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({ to: 'ada@example.com' })
    const link = /http:\/\/print\.test\/confirm\/([\w-]{43})/.exec(inbox[0].text)
    expect(link).not.toBeNull()

    const { confirmPublicFormRequest, publicRequestConfirmation } = await import('./publicSubmissions')
    expect(await publicRequestConfirmation(instance, link![1])).toEqual({ workspaceName: context.workspace.name })
    expect(inbox[0].text).not.toContain('bracket')
    expect(await confirmPublicFormRequest(instance, link![1])).toBe(true)
    expect(await confirmPublicFormRequest(instance, link![1])).toBe(false)
    expect(await publicRequestConfirmation(instance, link![1])).toBeNull()
    expect(await context.repository.getRequest(request.id)).toMatchObject({ contactConfirmed: true })
  })

  it('emails each request its own link, even from an address that confirmed before', async () => {
    const { instance, context, inbox, submit } = await openForm()
    const { confirmPublicFormRequest } = await import('./publicSubmissions')
    const token = (index: number) => /\/confirm\/([\w-]{43})/.exec(inbox[index].text)![1]

    await submit()
    await confirmPublicFormRequest(instance, token(0))
    expect(await submit()).toEqual({ status: 'submitted', confirmation: 'sent' })
    // The new request waits on its own link, so a script that knows the address cannot mail it again before a click.
    expect(await submit()).toEqual({ status: 'unconfirmed' })

    expect(inbox).toHaveLength(2)
    expect(token(1)).not.toBe(token(0))
    const requests = await context.repository.listRequests()
    expect(requests.filter(({ contactConfirmed }) => contactConfirmed)).toHaveLength(1)
    expect(requests).toHaveLength(2)
  })

  it('says when no email can go out, and holds no address for a request nobody was asked to confirm', async () => {
    const { instance, context, inbox, submit } = await openForm()

    instance.emailDelivery = undefined
    expect(await submit()).toEqual({ status: 'submitted', confirmation: 'unavailable' })
    instance.emailDelivery = { send: async () => Promise.reject(new Error('mail server down')), verify: async () => undefined }
    expect(await submit()).toEqual({ status: 'submitted', confirmation: 'unavailable' })
    expect(await submit()).toMatchObject({ status: 'submitted' })

    expect(inbox).toEqual([])
    expect(await context.repository.listRequests()).toHaveLength(3)
  })

  it('links only to the configured address, whatever host the visitor sends, and emails nothing without one', async () => {
    const { inbox, submit } = await openForm()
    const forged = { host: 'attacker.example', 'x-forwarded-host': 'attacker.example', 'x-forwarded-proto': 'https' }

    expect(await submit({}, {}, undefined, forged)).toEqual({ status: 'submitted', confirmation: 'sent' })
    expect(inbox[0].text).toMatch(/http:\/\/print\.test\/confirm\/[\w-]{43}/)
    expect(inbox[0].text + inbox[0].html).not.toContain('attacker.example')

    vi.stubEnv('BETTER_AUTH_URL', undefined)
    expect(await submit({ contact: { name: 'Grace', email: 'grace@example.com' } }, {}, undefined, forged)).toEqual({
      status: 'submitted',
      confirmation: 'unavailable',
    })
    expect(inbox).toHaveLength(1)
  })

  it('refuses a second open request from an address that never confirmed the first', async () => {
    const { context, inbox, submit } = await openForm()

    await submit()
    expect(await submit()).toEqual({ status: 'unconfirmed' })
    expect(await context.repository.listRequests()).toHaveLength(1)
    expect(inbox).toHaveLength(1)
  })

  it('holds a visitor to a few submissions, whatever address they type', async () => {
    const { context, submit } = await openForm()
    const { PUBLIC_SUBMISSIONS_PER_CLIENT } = await import('./publicRequestForm')
    const someone = (index: number) => ({ contact: { name: 'Visitor', email: `visitor${index}@example.com` } })

    for (let index = 0; index < PUBLIC_SUBMISSIONS_PER_CLIENT; index++)
      expect(await submit(someone(index))).toMatchObject({ status: 'submitted' })
    expect(await submit(someone(99))).toEqual({ status: 'rate-limited', retryAfterSeconds: expect.any(Number) })
    expect(await submit(someone(99), {}, '198.51.100.7')).toMatchObject({ status: 'submitted' })
    expect(await context.repository.listRequests()).toHaveLength(PUBLIC_SUBMISSIONS_PER_CLIENT + 1)
  })

  it('holds the workspace to its share from every address, and spends it only on submissions past the bot checks', async () => {
    const { context, submit } = await openForm()
    const { PUBLIC_SUBMISSIONS_PER_WORKSPACE } = await import('./publicRequestForm')
    const someone = (index: number) => ({ contact: { name: 'Visitor', email: `visitor${index}@example.com` } })
    const from = (index: number) => `198.51.${Math.floor(index / 250)}.${(index % 250) + 1}`

    // Bots that fill the honeypot from many addresses leave the workspace's share for real visitors.
    for (let index = 0; index < PUBLIC_SUBMISSIONS_PER_WORKSPACE; index++)
      await submit({ ...someone(index), website: 'https://spam.example' }, {}, from(index))
    for (let index = 0; index < PUBLIC_SUBMISSIONS_PER_WORKSPACE; index++)
      expect(await submit(someone(index), {}, from(1_000 + index))).toMatchObject({ status: 'submitted' })

    expect(await submit(someone(99), {}, from(2_000))).toEqual({ status: 'rate-limited', retryAfterSeconds: expect.any(Number) })
    expect(await context.repository.listRequests()).toHaveLength(PUBLIC_SUBMISSIONS_PER_WORKSPACE)
  })

  it('answers a filled honeypot like a new address and stores nothing, sending nothing', async () => {
    const { context, inbox, submit } = await openForm()

    expect(await submit({ website: 'https://spam.example' })).toEqual({ status: 'submitted', confirmation: 'sent' })
    expect(await context.repository.listRequests()).toEqual([])
    expect(inbox).toEqual([])
  })

  it("asks for the workspace's captcha and checks each token with its secret and the visitor's address", async () => {
    const { context, submit } = await openForm()
    const { saveRequestFormCaptcha } = await import('./requestFormCaptcha')
    await saveRequestFormCaptcha(context.repository, { siteKey: 'site-key', secretKey: 'secret-key' })
    const verifyCaptcha = vi.fn(async (_secret: string, token: string) => token === 'passed')

    expect(await submit({}, { verifyCaptcha })).toEqual({ status: 'captcha' })
    expect(verifyCaptcha).not.toHaveBeenCalled()
    expect(await submit({ captchaToken: 'failed' }, { verifyCaptcha })).toEqual({ status: 'captcha' })
    expect(await context.repository.listRequests()).toEqual([])

    expect(await submit({ captchaToken: 'passed' }, { verifyCaptcha })).toMatchObject({ status: 'submitted' })
    expect(verifyCaptcha).toHaveBeenLastCalledWith('secret-key', 'passed', expect.stringMatching(/^203\.0\.113\./))
    expect(await context.repository.listRequests()).toHaveLength(1)
  })

  it('treats a captcha service that cannot be reached as a failed check', async () => {
    const { context, submit } = await openForm()
    const { saveRequestFormCaptcha } = await import('./requestFormCaptcha')
    await saveRequestFormCaptcha(context.repository, { siteKey: 'site-key', secretKey: 'secret-key' })

    expect(await submit({ captchaToken: 'passed' }, { verifyCaptcha: async () => Promise.reject(new Error('offline')) })).toEqual({
      status: 'captcha',
    })
    expect(await context.repository.listRequests()).toEqual([])
  })

  it('answers as a missing workspace for a closed form or a slug nobody has', async () => {
    const { context, submit } = await openForm()

    await expect(submit({ workspaceSlug: 'nobody-here' })).rejects.toMatchObject({ status: 404 })
    await context.repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: false })
    await expect(submit()).rejects.toMatchObject({ status: 404 })
    expect(await context.repository.listRequests()).toEqual([])
  })
})
