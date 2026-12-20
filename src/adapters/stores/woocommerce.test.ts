import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guardedAgents } from '../outbound'
import { StoreRequestError, type StoreAgents } from './adapter'
import { selfSignedCertificate } from './fixtures/tls'
import updatedOrder from './fixtures/woocommerce-order-updated.json'
import { verifyWooCommerceWebhook, wooCommerceAdapter, wooCommerceOrder, wooCommercePaid } from './woocommerce'

const keys = { consumerKey: 'ck_test', consumerSecret: 'cs_test' }
const basic = `Basic ${Buffer.from(`${keys.consumerKey}:${keys.consumerSecret}`).toString('base64')}`
const tls = selfSignedCertificate()
/** Agents that trust the fake site's certificate and nothing else special. */
const trusted: StoreAgents = { httpsAgent: new https.Agent({ ca: tls.cert }) }

/** A WooCommerce site's REST API over https as it answers webhook requests, keeping the webhooks it holds, under `prefix`. */
function fakeWooCommerce(prefix = '') {
  const webhooks = new Map<string, { name: string; topic: string; delivery_url: string; secret: string; status: string }>()
  let next = 1
  const server = https.createServer(tls, async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString()
    const send = (status: number, json: object) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json))
    const url = new URL(request.url ?? '/', 'http://site')
    if (request.headers.authorization !== basic)
      return send(401, {
        code: 'woocommerce_rest_cannot_create',
        message: 'Sorry, you are not allowed to create resources.',
        data: { status: 401 },
      })
    if (request.method === 'POST' && url.pathname === `${prefix}/wp-json/wc/v3/webhooks`) {
      if (request.headers['content-type'] !== 'application/json')
        return send(400, { code: 'rest_invalid_json', message: 'Invalid JSON body.' })
      const webhook = JSON.parse(body)
      if (!String(webhook.delivery_url).startsWith('https://'))
        return send(400, { code: 'woocommerce_rest_webhook_invalid_delivery_url', message: 'Webhook delivery URL must be a valid URL.' })
      const id = next++
      webhooks.set(String(id), webhook)
      return send(201, { id, ...webhook })
    }
    const match = new RegExp(`^${prefix}/wp-json/wc/v3/webhooks/(\\d+)$`).exec(url.pathname)
    if (request.method === 'DELETE' && match) {
      if (url.searchParams.get('force') !== 'true')
        return send(501, { code: 'woocommerce_rest_trash_not_supported', message: 'Webhooks do not support trashing.' })
      if (!webhooks.delete(match[1])) return send(404, { code: 'woocommerce_rest_webhook_invalid_id', message: 'Invalid ID.' })
      return send(200, { id: Number(match[1]) })
    }
    send(404, { code: 'rest_no_route', message: 'No route was found matching the URL and request method.' })
  })
  return { server, webhooks }
}

async function listen(server: https.Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('WooCommerce adapter', () => {
  let fake: ReturnType<typeof fakeWooCommerce>
  let site: string
  const adapter = wooCommerceAdapter()
  const delivery = 'https://stlquest.example.com/api/stores/woocommerce/connection'

  beforeEach(async () => {
    fake = fakeWooCommerce()
    site = await listen(fake.server)
  })

  afterEach(async () => {
    await new Promise((resolve) => fake.server.close(resolve))
  })

  it('points the site’s order webhook at the connection, signed with a secret it chose and keeps', async () => {
    const { webhookId, credentials } = await adapter.register(site, keys, delivery, trusted)

    const webhook = fake.webhooks.get(webhookId)
    expect(webhook).toMatchObject({ topic: 'order.updated', delivery_url: delivery, status: 'active' })
    expect(credentials).toEqual({ ...keys, webhookSecret: webhook?.secret })
    expect(webhook?.secret).toMatch(/^[\w-]{43}$/)
  })

  it('chooses a new secret for each connection', async () => {
    const first = await adapter.register(site, keys, delivery, trusted)
    const second = await adapter.register(site, keys, delivery, trusted)

    expect(first.credentials?.webhookSecret).not.toBe(second.credentials?.webhookSecret)
  })

  it('removes the webhook it set up', async () => {
    const { webhookId, credentials } = await adapter.register(site, keys, delivery, trusted)

    await adapter.unregister(site, credentials!, webhookId, trusted)

    expect(fake.webhooks.size).toBe(0)
  })

  it('reaches a site that WordPress serves from a subfolder', async () => {
    await new Promise((resolve) => fake.server.close(resolve))
    fake = fakeWooCommerce('/store')
    site = `${await listen(fake.server)}/store`

    const { webhookId } = await adapter.register(site, keys, delivery, trusted)

    expect(fake.webhooks.has(webhookId)).toBe(true)
  })

  it('says what WooCommerce said when it refuses the keys', async () => {
    await expect(adapter.register(site, { ...keys, consumerSecret: 'cs_wrong' }, delivery, trusted)).rejects.toThrow(
      new StoreRequestError('401 Sorry, you are not allowed to create resources.'),
    )
  })

  it('says what WooCommerce said when it refuses the webhook', async () => {
    await expect(adapter.register(site, keys, 'http://stlquest.example.com/api', trusted)).rejects.toThrow(
      new StoreRequestError('400 Webhook delivery URL must be a valid URL.'),
    )
  })

  it('says a site that answers with something other than its API is not one', async () => {
    await expect(adapter.register(`${site}/elsewhere`, keys, delivery, trusted)).rejects.toThrow(
      new StoreRequestError('404 No route was found matching the URL and request method.'),
    )
  })

  it('reports a site it cannot reach as a refusal', async () => {
    await new Promise((resolve) => fake.server.close(resolve))
    fake = fakeWooCommerce()

    await expect(adapter.register(site, keys, delivery, trusted)).rejects.toBeInstanceOf(StoreRequestError)
  })

  it('never sends the keys to a site that is not https', async () => {
    let reached = false
    const plain = http.createServer((_request, response) => {
      reached = true
      response.end('{}')
    })
    const address = await new Promise<string>((resolve) =>
      plain.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(plain.address() as AddressInfo).port}`)),
    )

    await expect(adapter.register(address, keys, delivery, trusted)).rejects.toThrow(
      new StoreRequestError('the site must be an https:// address'),
    )
    await new Promise((resolve) => plain.close(resolve))
    expect(reached).toBe(false)
  })

  it('stops reading a site that answers with more than a webhook reply', async () => {
    let sent = 0
    const endless = https.createServer(tls, (_request, response) => {
      response.writeHead(201, { 'content-type': 'application/json' })
      const chunk = Buffer.alloc(64 * 1024, ' ')
      const write = () => {
        do sent += chunk.length
        while (response.write(chunk))
        response.once('drain', write)
      }
      write()
    })
    const address = await listen(endless)

    await expect(adapter.register(address, keys, delivery, trusted)).rejects.toThrow(
      new StoreRequestError('the site answered with more than 256 KB'),
    )
    // It hangs up near the limit, not once the site has sent many times more.
    expect(sent).toBeLessThan(16 * 1024 * 1024)
    endless.closeAllConnections()
    await new Promise((resolve) => endless.close(resolve))
  })

  it('gives up on a site that keeps answering too slowly to finish in time', async () => {
    const slow = https.createServer(tls, (_request, response) => {
      response.writeHead(201, { 'content-type': 'application/json' })
      const drip = setInterval(() => response.write(' '), 20)
      response.on('close', () => clearInterval(drip))
    })
    const address = await listen(slow)

    await expect(wooCommerceAdapter({ timeoutMs: 300 }).register(address, keys, delivery, trusted)).rejects.toThrow(
      new StoreRequestError('no answer within 0.3 seconds'),
    )
    slow.closeAllConnections()
    await new Promise((resolve) => slow.close(resolve))
  })

  it('reaches a site only through the agents it is given, which refuse a private network', async () => {
    await expect(adapter.register(site, keys, delivery, guardedAgents())).rejects.toThrow(/public internet address/)
    expect(fake.webhooks.size).toBe(0)
  })
})

describe('WooCommerce webhooks', () => {
  const credentials = { ...keys, webhookSecret: 'whsec_test' }
  const body = new TextEncoder().encode(JSON.stringify(updatedOrder))
  const signature = (secret: string) => crypto.createHmac('sha256', secret).update(body).digest('base64')

  it('accepts a body signed with the webhook secret', () => {
    expect(verifyWooCommerceWebhook(new Headers({ 'x-wc-webhook-signature': signature('whsec_test') }), body, credentials)).toBe(true)
  })

  it('refuses a body signed with anything else, not signed, or for a connection without a secret yet', () => {
    expect([
      verifyWooCommerceWebhook(new Headers({ 'x-wc-webhook-signature': signature('whsec_other') }), body, credentials),
      verifyWooCommerceWebhook(new Headers({ 'x-wc-webhook-signature': signature(keys.consumerSecret) }), body, credentials),
      verifyWooCommerceWebhook(new Headers(), body, credentials),
      verifyWooCommerceWebhook(new Headers({ 'x-wc-webhook-signature': signature('') }), body, keys),
    ]).toEqual([false, false, false, false])
  })

  it('reads a paid order’s products by their IDs, with who it is billed to and what the buyer chose', () => {
    expect(wooCommerceOrder(updatedOrder)).toEqual({
      id: '727',
      number: '#727',
      buyer: { name: 'Jon Doe', email: 'jon@example.com' },
      lines: [
        { id: '315', productId: '93', title: 'Articulated Dragon - Red', quantity: 2, options: [{ name: 'Colour', value: 'Red' }] },
        { id: '316', productId: '94', title: 'Cable Clip Set', quantity: 3 },
        { id: '317', productId: '95', title: 'Sticker', quantity: 1 },
      ],
    })
  })

  it('keeps a line whose product was deleted, without a product, and leaves out lines with nothing to make', () => {
    const order = wooCommerceOrder({
      ...updatedOrder,
      number: '',
      line_items: [
        { ...updatedOrder.line_items[0], product_id: 0, name: '' },
        { ...updatedOrder.line_items[1], quantity: 0 },
      ],
    })

    expect(order).toMatchObject({ id: '727', number: '#727', lines: [{ id: '315', title: '315', quantity: 2 }] })
    expect(order?.lines[0]).not.toHaveProperty('productId')
    expect(order?.lines).toHaveLength(1)
  })

  it('makes no buyer of an order billed without an email or a name', () => {
    expect([
      wooCommerceOrder({ ...updatedOrder, billing: { ...updatedOrder.billing, email: '' } }),
      wooCommerceOrder({ ...updatedOrder, billing: { ...updatedOrder.billing, first_name: ' ', last_name: '' } }),
      wooCommerceOrder({ ...updatedOrder, billing: null }),
      wooCommerceOrder({ ...updatedOrder, billing: 'Jon' }),
    ]).toEqual(Array(4).fill(expect.not.objectContaining({ buyer: expect.anything() })))
    expect(wooCommerceOrder({ ...updatedOrder, billing: { ...updatedOrder.billing, last_name: '' } })?.buyer).toEqual({
      name: 'Jon',
      email: 'jon@example.com',
    })
  })

  it('notes only the choices the buyer saw, by the names they saw', () => {
    const order = wooCommerceOrder({
      ...updatedOrder,
      line_items: [
        {
          ...updatedOrder.line_items[0],
          meta_data: [
            { key: 'pa_material', value: 'petg', display_key: 'Material', display_value: ' PETG ' },
            { key: 'Engraving', value: 'For Sam', display_value: 'For Sam' },
            { key: '_reduced_stock', value: '2', display_key: '_reduced_stock', display_value: '2' },
            { key: 'gift_wrap', value: { on: true }, display_key: 'Gift wrap', display_value: { on: true } },
            { key: 'blank', value: '', display_key: 'Blank', display_value: '  ' },
            { key: 7 },
            null,
          ],
        },
        { ...updatedOrder.line_items[1], meta_data: 'not a list' },
      ],
    })

    expect(order?.lines.map((line) => line.options)).toEqual([
      [
        { name: 'Material', value: 'PETG' },
        { name: 'Engraving', value: 'For Sam' },
      ],
      undefined,
    ])
  })

  it('trims a product’s name and cuts a long one, so a title stays a title', () => {
    const order = wooCommerceOrder({
      ...updatedOrder,
      number: null,
      line_items: [{ ...updatedOrder.line_items[0], name: `  ${'D'.repeat(300)}  ` }],
    })

    expect({ number: order?.number, title: order?.lines[0]?.title }).toEqual({ number: '#727', title: 'D'.repeat(256) })
  })

  it('reads nothing from a body that is not an order', () => {
    expect([
      wooCommerceOrder({ webhook_id: 12 }),
      wooCommerceOrder([]),
      wooCommerceOrder({ ...updatedOrder, line_items: [{ id: 'x' }] }),
    ]).toEqual([undefined, undefined, undefined])
  })

  it('takes an updated order as paid once it is processing or completed', () => {
    const headers = new Headers({ 'x-wc-webhook-topic': 'order.updated' })
    expect(
      ['pending', 'on-hold', 'processing', 'completed', 'cancelled', 'refunded', 'failed'].map((status) =>
        wooCommercePaid(headers, { ...updatedOrder, status }),
      ),
    ).toEqual([false, false, true, true, false, false, false])
  })

  it('drops every other delivery a site sends', () => {
    expect([
      wooCommercePaid(new Headers({ 'x-wc-webhook-topic': 'order.created' }), updatedOrder),
      wooCommercePaid(new Headers({ 'x-wc-webhook-topic': 'product.updated' }), updatedOrder),
      wooCommercePaid(new Headers(), updatedOrder),
      wooCommercePaid(new Headers({ 'x-wc-webhook-topic': 'order.updated' }), 'webhook_id=12'),
    ]).toEqual([false, false, false, false])
  })
})
