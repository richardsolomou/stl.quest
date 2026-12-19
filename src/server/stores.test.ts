import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selfSignedCertificate } from '../adapters/stores/fixtures/tls'
import type { StoreConnectionRecord } from '../core/types'

const keys = { consumerKey: 'ck_test', consumerSecret: 'cs_test' }
const request = new Request('https://stlquest.example.com/settings/stores')
const refused = (detail: string) => `refused: ${detail}`
const tls = selfSignedCertificate()

/** A WooCommerce site over https that keeps the webhooks STL Quest makes and removes. */
function fakeSite() {
  const webhooks = new Map<string, { delivery_url: string; secret: string }>()
  const server = https.createServer(tls, async (incoming, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of incoming) chunks.push(chunk as Buffer)
    const send = (status: number, json: object) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json))
    const url = new URL(incoming.url ?? '/', 'http://site')
    if (incoming.method === 'POST' && url.pathname === '/wp-json/wc/v3/webhooks') {
      const id = String(webhooks.size + 7)
      webhooks.set(id, JSON.parse(Buffer.concat(chunks).toString()))
      return send(201, { id: Number(id) })
    }
    const match = /^\/wp-json\/wc\/v3\/webhooks\/(\d+)$/.exec(url.pathname)
    if (incoming.method === 'DELETE' && match && webhooks.delete(match[1])) return send(200, { id: Number(match[1]) })
    send(404, { code: 'rest_no_route', message: 'No route was found matching the URL and request method.' })
  })
  return { server, webhooks }
}

describe('store registration', () => {
  let temporary: string
  let site: ReturnType<typeof fakeSite>
  let address: string

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-store-registration-'))
    vi.stubEnv('DATA_DIR', temporary)
    site = fakeSite()
    await new Promise<void>((resolve) => site.server.listen(0, '127.0.0.1', resolve))
    address = `https://127.0.0.1:${(site.server.address() as AddressInfo).port}`
    // A self-hosted install reaches the site through Node's default agent, here trusting the fake site's certificate.
    https.globalAgent.options.ca = tls.cert
  })

  afterEach(async () => {
    delete https.globalAgent.options.ca
    vi.unstubAllEnvs()
    vi.resetModules()
    await new Promise((resolve) => site.server.close(resolve))
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('keeps the webhook secret it chose for a WooCommerce store, encrypted, so the deliveries it signs verify', async () => {
    const { registerStore, storeCredentials } = await import('./stores')
    const { storeAdapters } = await import('../adapters/stores')

    const registered = await registerStore(request, 'woocommerce', address, keys, refused)('connection')

    const webhook = site.webhooks.get(registered.webhookId)
    const body = JSON.stringify({ id: 727, status: 'processing' })
    const signature = crypto.createHmac('sha256', webhook!.secret).update(body).digest('base64')
    expect({
      deliveryUrl: webhook?.delivery_url,
      stored: registered.credentialsJson.includes(webhook!.secret),
      credentials: storeCredentials(registered),
      verified: storeAdapters.woocommerce.verify(
        new Headers({ 'x-wc-webhook-signature': signature }),
        new TextEncoder().encode(body),
        storeCredentials(registered),
      ),
    }).toEqual({
      deliveryUrl: 'https://stlquest.example.com/api/stores/woocommerce/connection',
      stored: false,
      credentials: { ...keys, webhookSecret: webhook?.secret },
      verified: true,
    })
  })

  it('removes the webhook when the connection goes', async () => {
    const { registerStore, unregisterStore } = await import('./stores')
    const registered = await registerStore(request, 'woocommerce', address, keys, refused)('connection')

    await unregisterStore({ provider: 'woocommerce', shop: address, ...registered } as StoreConnectionRecord)

    expect(site.webhooks.size).toBe(0)
  })

  it('reaches a store on a private network from a self-hosted install', async () => {
    const { registerStore } = await import('./stores')

    await registerStore(request, 'woocommerce', address, keys, refused)('connection')

    expect(site.webhooks.size).toBe(1)
  })

  it('refuses a store on a private network from the hosted service, with why', async () => {
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    const { registerStore } = await import('./stores')

    const failure = await registerStore(request, 'woocommerce', address, keys, refused)('connection').catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(Response)
    expect({ status: (failure as Response).status, text: await (failure as Response).text(), made: site.webhooks.size }).toEqual({
      status: 400,
      text: expect.stringMatching(/^refused: .*public internet address/),
      made: 0,
    })
  })

  it('does not reach a private network to remove a webhook from the hosted service either', async () => {
    const { registerStore, unregisterStore } = await import('./stores')
    const registered = await registerStore(request, 'woocommerce', address, keys, refused)('connection')
    vi.stubEnv('STLQUEST_HOSTED', 'true')

    await expect(unregisterStore({ provider: 'woocommerce', shop: address, ...registered } as StoreConnectionRecord)).rejects.toThrow(
      /public internet address/,
    )
    expect(site.webhooks.size).toBe(1)
  })
})
