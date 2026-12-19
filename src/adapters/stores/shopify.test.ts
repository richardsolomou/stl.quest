import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StoreRequestError } from './adapter'
import paidOrder from './fixtures/shopify-orders-paid.json'
import { SHOPIFY_API_VERSION, shopifyAdapter, shopifyOrder, verifyShopifyWebhook } from './shopify'

const credentials = { clientId: 'client-id', clientSecret: 'client-secret' }
const shop = 'my-shop.myshopify.com'

/** Shopify as the client credentials grant and the GraphQL Admin API answer it, keeping the webhooks it holds. */
function fakeShopify() {
  const webhooks = new Map<string, { topic: string; uri: string }>()
  const grants = { count: 0 }
  let next = 1
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString()
    const send = (status: number, json: object) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json))
    if (request.url === '/admin/oauth/access_token' && request.headers['content-type'] === 'application/x-www-form-urlencoded') {
      const form = new URLSearchParams(body)
      if (form.get('grant_type') !== 'client_credentials' || form.get('client_id') !== credentials.clientId) {
        return send(400, { error: 'invalid_client', error_description: 'Client credentials are invalid' })
      }
      if (form.get('client_secret') !== credentials.clientSecret) {
        return send(400, { error: 'invalid_client', error_description: 'Client credentials are invalid' })
      }
      grants.count++
      return send(200, { access_token: 'shpat_fake', scope: 'read_orders', expires_in: 86399 })
    }
    if (request.url === `/admin/api/${SHOPIFY_API_VERSION}/graphql.json`) {
      if (!['shpat_fake', 'shpat_lasting'].includes(String(request.headers['x-shopify-access-token'])))
        return send(401, { errors: '[API] Invalid API key or access token' })
      const { query, variables } = JSON.parse(body) as { query: string; variables: Record<string, any> }
      if (query.includes('webhookSubscriptionCreate(')) {
        const { uri } = variables.webhookSubscription
        if (!uri.startsWith('https://'))
          return send(200, {
            data: {
              webhookSubscriptionCreate: {
                webhookSubscription: null,
                userErrors: [{ field: ['webhookSubscription', 'uri'], message: 'Address is invalid' }],
              },
            },
          })
        const id = `gid://shopify/WebhookSubscription/${next++}`
        webhooks.set(id, { topic: variables.topic, uri })
        return send(200, { data: { webhookSubscriptionCreate: { webhookSubscription: { id }, userErrors: [] } } })
      }
      if (query.includes('webhookSubscriptionDelete(')) {
        const deleted = webhooks.delete(variables.id)
        return send(200, {
          data: {
            webhookSubscriptionDelete: deleted
              ? { deletedWebhookSubscriptionId: variables.id, userErrors: [] }
              : { deletedWebhookSubscriptionId: null, userErrors: [{ field: ['id'], message: 'Webhook subscription does not exist' }] },
          },
        })
      }
    }
    send(404, { errors: 'Not Found' })
  })
  return { server, webhooks, grants }
}

describe('Shopify adapter', () => {
  let fake: ReturnType<typeof fakeShopify>
  let adapter: ReturnType<typeof shopifyAdapter>

  beforeEach(async () => {
    fake = fakeShopify()
    await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve))
    const { port } = fake.server.address() as AddressInfo
    adapter = shopifyAdapter(() => `http://127.0.0.1:${port}`)
  })

  afterEach(async () => {
    await new Promise((resolve) => fake.server.close(resolve))
  })

  it('points the store’s paid-order webhook at the connection', async () => {
    const { webhookId } = await adapter.register(shop, credentials, 'https://print.example/api/stores/shopify/1')

    expect(fake.webhooks.get(webhookId)).toEqual({ topic: 'ORDERS_PAID', uri: 'https://print.example/api/stores/shopify/1' })
  })

  it('removes the webhook it set up', async () => {
    const { webhookId } = await adapter.register(shop, credentials, 'https://print.example/api/stores/shopify/1')

    await adapter.unregister(shop, credentials, webhookId)

    expect(fake.webhooks.size).toBe(0)
  })

  it('uses an app’s lasting Admin API token without asking for one', async () => {
    const { webhookId } = await adapter.register(
      shop,
      { ...credentials, accessToken: 'shpat_lasting' },
      'https://print.example/api/stores/shopify/1',
    )

    expect(fake.webhooks.has(webhookId)).toBe(true)
    expect(fake.grants.count).toBe(0)
  })

  it('says what Shopify said when it refuses the credentials', async () => {
    const refused = adapter.register(shop, { ...credentials, clientSecret: 'wrong' }, 'https://print.example/api/stores/shopify/1')

    await expect(refused).rejects.toEqual(new StoreRequestError('400 Client credentials are invalid'))
  })

  it('says what Shopify said when it refuses the webhook', async () => {
    const refused = adapter.register(shop, credentials, 'http://localhost:3000/api/stores/shopify/1')

    await expect(refused).rejects.toEqual(new StoreRequestError('Address is invalid'))
  })
})

describe('Shopify webhooks', () => {
  const body = new TextEncoder().encode(JSON.stringify(paidOrder))
  const signed = (secret: string) =>
    new Headers({ 'x-shopify-hmac-sha256': crypto.createHmac('sha256', secret).update(body).digest('base64') })

  it('accepts a body signed with the client secret', () => {
    expect(verifyShopifyWebhook(signed('client-secret'), body, credentials)).toBe(true)
  })

  it('refuses a body signed with anything else, or not signed', () => {
    expect(verifyShopifyWebhook(signed('shpat_lasting'), body, { ...credentials, accessToken: 'shpat_lasting' })).toBe(false)
    expect(verifyShopifyWebhook(new Headers(), body, credentials)).toBe(false)
  })

  it('reads a paid order’s products by their exact IDs, its buyer, and what they chose', () => {
    expect(shopifyOrder(paidOrder)).toEqual({
      id: '820982911946154508',
      number: '#1001',
      buyer: { name: 'Jon Doe', email: 'jon@example.com' },
      lines: [
        {
          id: '866550311766439020',
          productId: '632910392',
          title: 'Articulated Dragon',
          variantTitle: 'Red / Large',
          quantity: 3,
          options: [
            { name: '', value: 'Red' },
            { name: '', value: 'Large' },
            { name: 'Colour', value: 'Red' },
          ],
        },
        {
          id: '141249953214522974',
          productId: '921728736',
          title: 'Planter',
          quantity: 1,
          options: [{ name: 'Engraving', value: 'For Sam' }],
        },
        { id: '518995019', productId: '788032119', title: 'Sticker pack', quantity: 2 },
      ],
    })
  })

  it('names the buyer from the billing or shipping address, and leaves out a buyer it cannot reach', () => {
    const { customer: _customer, ...rest } = paidOrder
    // A gift ships to someone else; the order is billed to the buyer.
    const guest = { ...rest, shipping_address: { first_name: 'Sam', last_name: 'Roe' } }
    const unnamed = { ...guest, billing_address: null }

    expect(shopifyOrder(guest)?.buyer).toEqual({ name: 'Jon Doe', email: 'jon@example.com' })
    expect(shopifyOrder(unnamed)?.buyer).toEqual({ name: 'Sam Roe', email: 'jon@example.com' })
    expect(shopifyOrder({ ...unnamed, shipping_address: 'nobody' })).not.toHaveProperty('buyer')
    expect(shopifyOrder({ ...paidOrder, email: null, contact_email: null, customer: { first_name: 'Jon' } })).not.toHaveProperty('buyer')
  })

  it('reads every line of a large order', () => {
    const lines = Array.from({ length: 300 }, (_, index) => ({
      ...paidOrder.line_items[0],
      id: index + 1,
      admin_graphql_api_id: undefined,
    }))

    expect(shopifyOrder({ ...paidOrder, line_items: lines })?.lines).toHaveLength(300)
  })

  it('tells a paid order from the other deliveries a store sends', () => {
    const adapter = shopifyAdapter()

    expect([
      adapter.paid(new Headers({ 'x-shopify-topic': 'orders/paid' }), paidOrder),
      adapter.paid(new Headers({ 'x-shopify-topic': 'orders/create' }), paidOrder),
    ]).toEqual([true, false])
    expect([adapter.order(paidOrder)?.number, adapter.order({ id: 'order' })]).toEqual(['#1001', undefined])
  })
})
