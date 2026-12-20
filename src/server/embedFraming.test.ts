import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, PRICE_CALCULATOR_SETTING } from '../core/priceCalculator'
import { DEFAULT_REQUEST_FORM_SETTINGS, REQUEST_FORM_SETTING, type RequestFormSettings } from '../core/requestForm'

type Server = (context: Record<string, unknown>) => Promise<{ response: Response } | Response>
const server = (middleware: { options: { server?: unknown } }) => middleware.options.server as Server

// Each test starts the whole application.
describe('who may frame a page', { timeout: 30_000 }, () => {
  let temporary: string
  let owner: { id: string } | undefined

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-framing-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
  })

  afterEach(async () => {
    delete process.env.DATA_DIR
    owner = undefined
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  /** A workspace whose public form has `form` over an open, priced form. */
  async function workspace(name: string, form: Partial<RequestFormSettings>, { priced = true } = {}) {
    const { app } = await import('./app')
    const instance = await app()
    owner ??= (await instance.auth.api.signUpEmail({ body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' } })).user
    const created = await instance.repository.createWorkspace(owner, name)
    const repository = await instance.repository.scoped(created.id)
    await repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true, ...form })
    if (priced) await repository.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
    return created.slug
  }

  /** The framing headers the security middleware gives a rendered GET of `pathname`. */
  async function framing(pathname: string, handlerType = 'router') {
    const { securityHeadersMiddleware } = await import('./middleware')
    const result = await server(securityHeadersMiddleware)({
      request: new Request(`http://print.test${pathname}`),
      pathname,
      handlerType,
      next: async () => ({ response: new Response('page') }),
    })
    const headers = (result instanceof Response ? result : result.response).headers
    const policy = headers.get('content-security-policy') ?? ''
    return {
      frameAncestors: /frame-ancestors ([^;]+)/.exec(policy)?.[1],
      xFrameOptions: headers.get('x-frame-options'),
      keepsTheRest: policy.includes("default-src 'self'") && policy.includes("object-src 'none'"),
    }
  }

  /** Whether the page at `pathname` may load the captcha's script and frame. */
  async function loadsCaptcha(pathname: string, handlerType = 'router') {
    const { securityHeadersMiddleware } = await import('./middleware')
    const result = await server(securityHeadersMiddleware)({
      request: new Request(`http://print.test${pathname}`),
      pathname,
      handlerType,
      next: async () => ({ response: new Response('page') }),
    })
    const policy = (result instanceof Response ? result : result.response).headers.get('content-security-policy') ?? ''
    const sources = (directive: string) => new RegExp(`${directive} ([^;]+)`).exec(policy)?.[1].split(' ') ?? []
    const allowsCaptcha = (directive: string) =>
      sources(directive).some((source) => {
        if (!URL.canParse(source)) return false
        const url = new URL(source)
        return url.protocol === 'https:' && url.hostname === 'challenges.cloudflare.com'
      })
    return { script: allowsCaptcha('script-src'), frame: allowsCaptcha('frame-src') }
  }

  it("opens each workspace's form only to the sites that workspace lists", async () => {
    const shop = await workspace('Shop farm', { embedOrigins: ['https://shop.example'] })
    const club = await workspace('Club farm', { embedOrigins: ['https://club.example', 'http://localhost:8080'] })

    expect(await framing(`/r/${shop}`)).toEqual({ frameAncestors: 'https://shop.example', xFrameOptions: null, keepsTheRest: true })
    expect(await framing(`/r/${club}/`)).toEqual({
      frameAncestors: 'https://club.example http://localhost:8080',
      xFrameOptions: null,
      keepsTheRest: true,
    })
  })

  it('opens a form served under a base path, as its snippet links to it', async () => {
    vi.stubEnv('BASE_PATH', '/stlquest')
    try {
      const shop = await workspace('Shop farm', { embedOrigins: ['https://shop.example'] })

      expect((await framing(`/stlquest/r/${shop}`)).frameAncestors).toBe('https://shop.example')
      expect((await framing(`/r/${shop}`)).frameAncestors).toBe("'none'")
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('keeps refusing frames on every other page', async () => {
    const shop = await workspace('Shop farm', { embedOrigins: ['https://shop.example'] })
    const refused = { frameAncestors: "'none'", xFrameOptions: 'DENY', keepsTheRest: true }

    expect(await framing('/')).toEqual(refused)
    expect(await framing('/settings/request-form')).toEqual(refused)
    expect(await framing(`/r/${shop}/elsewhere`)).toEqual(refused)
    expect(await framing(`/r/${shop}`, 'serverFn')).toEqual(refused)
  })

  it('refuses frames for a form with no sites listed, a closed form, and an unknown workspace', async () => {
    const unlisted = await workspace('Unlisted farm', {})
    const closed = await workspace('Closed farm', { enabled: false, embedOrigins: ['https://shop.example'] })
    const refused = { frameAncestors: "'none'", xFrameOptions: 'DENY', keepsTheRest: true }

    expect(await framing(`/r/${unlisted}`)).toEqual(refused)
    expect(await framing(`/r/${closed}`)).toEqual(refused)
    expect(await framing('/r/nobody-here')).toEqual(refused)
    expect(await framing('/r/%E0%A4%A')).toEqual(refused)
  })

  it('frames an open form that shows no prices, since it still takes requests', async () => {
    const hidden = await workspace('Hidden farm', { showPrices: false, embedOrigins: ['https://shop.example'] })
    const unpriced = await workspace('Unpriced farm', { embedOrigins: ['https://shop.example'] }, { priced: false })

    expect((await framing(`/r/${hidden}`)).frameAncestors).toBe('https://shop.example')
    expect((await framing(`/r/${unpriced}`)).frameAncestors).toBe('https://shop.example')
  })

  it('lets only form pages load the captcha, framed or not', async () => {
    const shop = await workspace('Shop farm', { embedOrigins: ['https://shop.example'] })
    const unlisted = await workspace('Unlisted farm', {})

    expect(await loadsCaptcha(`/r/${shop}`)).toEqual({ script: true, frame: true })
    expect(await loadsCaptcha(`/r/${unlisted}`)).toEqual({ script: true, frame: true })
    expect(await loadsCaptcha('/')).toEqual({ script: false, frame: false })
    expect(await loadsCaptcha('/settings/request-form')).toEqual({ script: false, frame: false })
    expect(await loadsCaptcha(`/r/${shop}`, 'serverFn')).toEqual({ script: false, frame: false })
  })
})
