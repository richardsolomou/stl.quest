import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import paidOrder from '../adapters/stores/fixtures/shopify-orders-paid.json'
import wooOrder from '../adapters/stores/fixtures/woocommerce-order-updated.json'

const connectionId = 'shop-connection'
const clientSecret = 'shpss_test-secret'
const owner = { id: 'owner', name: 'Owner', email: 'owner@example.com' }
const accessToken = 'shpat_test-token'
let temporary: string

const sign = (body: string, secret = clientSecret) => crypto.createHmac('sha256', secret).update(body).digest('base64')

function delivery(
  order: object | string = paidOrder,
  { topic = 'orders/paid', secret = clientSecret, provider = 'shopify', connection = connectionId } = {},
) {
  const body = typeof order === 'string' ? order : JSON.stringify(order)
  return {
    request: new Request(`http://localhost/api/stores/${provider}/${connection}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-shopify-topic': topic, 'x-shopify-hmac-sha256': sign(body, secret) },
      body,
    }),
    provider,
    connection,
  }
}

async function receive({ request, provider, connection }: ReturnType<typeof delivery>) {
  const { receiveStoreWebhook } = await import('./storeIngest')
  return await receiveStoreWebhook(request, provider, connection)
}

async function workspace() {
  const { app } = await import('./app')
  const target = await (await app()).storeWebhookTarget(connectionId)
  return target!.runtime
}

/** The order lines recorded, as a caller sees them. */
async function recordedLines() {
  const { repository } = await workspace()
  const { storeOrderLines } = await import('../db/schema')
  const lines = await repository.database.select().from(storeOrderLines).all()
  return lines
    .map(({ orderId, lineId, orderNumber, productId, title, quantity }) => ({ orderId, lineId, orderNumber, productId, title, quantity }))
    .sort((a, b) => a.title.localeCompare(b.title))
}

describe('Store webhook ingest', () => {
  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-stores-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const { user } = await import('../db/schema')
    const { encryptSetting } = await import('./integrations')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    const now = new Date()
    await seed.database
      .insert(user)
      .values({ ...owner, emailVerified: true, createdAt: now, updatedAt: now, role: 'requester' })
      .run()
    await seed.addWorkspaceMember(owner.id, 'owner')
    await seed.createStoreConnection(
      {
        id: connectionId,
        provider: 'shopify',
        shop: 'my-shop.myshopify.com',
        credentialsJson: JSON.stringify(encryptSetting({ clientId: 'client-id', clientSecret, accessToken })),
        webhookId: 'webhook-1',
      },
      Date.now(),
    )
    await seed.close()
  })

  afterEach(async () => {
    delete process.env.DATA_DIR
    delete process.env.PRINTS_DIR
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('records each line of a paid order signed with the client secret', async () => {
    const response = await receive(delivery())

    expect({ status: response.status, lines: await recordedLines() }).toEqual({
      status: 204,
      lines: [
        {
          orderId: '820982911946154508',
          lineId: '866550311766439020',
          orderNumber: '#1001',
          productId: '632910392',
          title: 'Articulated Dragon',
          quantity: 3,
        },
        {
          orderId: '820982911946154508',
          lineId: '141249953214522974',
          orderNumber: '#1001',
          productId: '921728736',
          title: 'Planter',
          quantity: 1,
        },
        {
          orderId: '820982911946154508',
          lineId: '518995019',
          orderNumber: '#1001',
          productId: '788032119',
          title: 'Sticker pack',
          quantity: 2,
        },
      ],
    })
  })

  it('makes a request of each line for the buyer, with a copy of the linked product’s model and its material', async () => {
    const { repository, assets } = await workspace()
    await assets.write('models/dragon.stl', new TextEncoder().encode('solid dragon'))
    const model = await repository.createRequest({
      name: 'Dragon master',
      fileName: 'dragon.stl',
      filePath: 'models/dragon.stl',
      quantity: 1,
      ownerUserId: owner.id,
    })
    await repository.changeInventory('consumables', (current) => [
      ...current,
      { id: 'pla-red', kind: 'filament', name: 'PLA · Red', pricePerKg: 20 },
      { id: 'pla-blue', kind: 'filament', name: 'PLA · Blue', pricePerKg: 20 },
    ])
    await repository.setStoreProductLink(connectionId, { productId: '632910392', printed: true, modelRequestId: model }, Date.now())
    await repository.setStoreProductLink(connectionId, { productId: '788032119', printed: false }, Date.now())

    expect((await receive(delivery())).status).toBe(204)
    expect((await receive(delivery())).status).toBe(204)

    const storeRequests = async () =>
      (await repository.listRequests()).filter(({ id }) => id !== model).sort((a, b) => a.name.localeCompare(b.name))
    // The copy runs after the reply, then the copied model is queued for its previews.
    await vi.waitFor(async () => expect(await repository.assetGenerationJobs((await storeRequests())[0]!.id)).not.toEqual([]))
    const made = await storeRequests()
    const contact = { name: 'Jon Doe', email: 'jon@example.com' }
    const sourceUrl = 'https://my-shop.myshopify.com/admin/orders/820982911946154508'
    expect(made).toMatchObject([
      {
        name: 'Articulated Dragon — Red / Large',
        quantity: 3,
        contact,
        sourceUrl,
        notes: 'Shopify order #1001\nColour: Red',
        materialId: 'pla-red',
        fileName: 'dragon.stl',
      },
      { name: 'Planter', quantity: 1, contact, sourceUrl, notes: 'Shopify order #1001\nEngraving: For Sam' },
    ])
    expect(made[1]?.filePath).toBeUndefined()
    expect(await repository.assetGenerationJobs(made[1]!.id)).toEqual([])
    expect(await new Response((await assets.read(made[0]!.filePath!)).stream).text()).toBe('solid dragon')
  })

  it('makes no request from a delivery it refuses', async () => {
    await receive(delivery(paidOrder, { secret: 'someone-else' }))
    const { repository } = await workspace()

    expect(await repository.listRequests()).toEqual([])
  })

  it('lists each product the orders named, with how many orders named it and its link', async () => {
    await receive(delivery())
    await receive(delivery({ ...paidOrder, id: 1002, admin_graphql_api_id: 'gid://shopify/Order/1002', name: '#1002' }))
    const { repository } = await workspace()
    await repository.setStoreProductLink(connectionId, { productId: '788032119', printed: false }, Date.now())

    const products = await repository.listStoreProducts()

    expect(products.sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      { connectionId, productId: '632910392', title: 'Articulated Dragon', orders: 2 },
      { connectionId, productId: '921728736', title: 'Planter', orders: 2 },
      { connectionId, productId: '788032119', title: 'Sticker pack', orders: 2, link: { productId: '788032119', printed: false } },
    ])
  })

  it('records nothing new when the same delivery arrives again', async () => {
    await receive(delivery())

    const response = await receive(delivery())

    expect({ status: response.status, lines: (await recordedLines()).length }).toEqual({ status: 204, lines: 3 })
  })

  it('refuses a delivery signed with another secret', async () => {
    const response = await receive(delivery(paidOrder, { secret: 'someone-else' }))

    expect({ status: response.status, lines: await recordedLines() }).toEqual({ status: 401, lines: [] })
  })

  it('refuses a delivery signed with the Admin API token, which does not sign webhooks', async () => {
    const response = await receive(delivery(paidOrder, { secret: accessToken }))

    expect({ status: response.status, lines: await recordedLines() }).toEqual({ status: 401, lines: [] })
  })

  it('refuses a connection that does not exist the same way', async () => {
    const response = await receive(delivery(paidOrder, { connection: 'missing' }))

    expect(response.status).toBe(401)
  })

  it('refuses a connection that does not exist without reading what it sent', async () => {
    let read = false
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true
          controller.enqueue(new TextEncoder().encode(JSON.stringify(paidOrder)))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    const request = new Request('http://localhost/api/stores/shopify/missing', { method: 'POST', body, duplex: 'half' } as RequestInit)

    const response = await receive({ request, provider: 'shopify', connection: 'missing' })

    expect({ status: response.status, read }).toEqual({ status: 401, read: false })
  })

  it('refuses a delivery for the connection under another provider', async () => {
    const response = await receive(delivery(paidOrder, { provider: 'woocommerce' }))

    expect(response.status).toBe(401)
  })

  it('refuses a signed body that is not JSON', async () => {
    const response = await receive(delivery('not json'))

    expect(response.status).toBe(400)
  })

  it('refuses a body over the limit before reading its signature', async () => {
    const response = await receive(delivery({ padding: 'x'.repeat(2 * 1024 * 1024) }))

    expect({ status: response.status, lines: await recordedLines() }).toEqual({ status: 413, lines: [] })
  })

  it('acknowledges a signed paid order it cannot read and reports which connection, webhook, and order, so the store does not retry it forever', async () => {
    const { logger } = await import('./logger')
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)

    const response = await receive(delivery({ id: 5891234567890, line_items: 'not lines' }))
    await receive(delivery({ line_items: 'not lines' }))

    expect({ status: response.status, lines: await recordedLines() }).toEqual({ status: 204, lines: [] })
    const reported = { event: 'store_order_unreadable', provider: 'shopify', connection_id: connectionId, webhook_id: 'webhook-1' }
    const reports = (warn.mock.calls as unknown as [{ event: string }, string][]).filter(([{ event }]) => event === reported.event)
    expect(reports).toEqual([
      [{ ...reported, order_id: '5891234567890' }, expect.any(String)],
      [reported, expect.any(String)],
    ])
  })

  it('acknowledges and drops a signed delivery of another topic', async () => {
    const response = await receive(delivery(paidOrder, { topic: 'orders/create' }))

    expect({ status: response.status, lines: await recordedLines() }).toEqual({ status: 204, lines: [] })
  })
})

describe('Store webhook ingest from WooCommerce', () => {
  const wooConnection = 'woo-connection'
  const webhookSecret = 'chosen-webhook-secret'
  const wooDelivery = (
    order: object | string = wooOrder,
    { topic = 'order.updated', secret = webhookSecret, connection = wooConnection } = {},
  ) => {
    const body = typeof order === 'string' ? order : JSON.stringify(order)
    return {
      request: new Request(`http://localhost/api/stores/woocommerce/${connection}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wc-webhook-topic': topic, 'x-wc-webhook-signature': sign(body, secret) },
        body,
      }),
      provider: 'woocommerce',
      connection,
    }
  }

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-stores-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const { user } = await import('../db/schema')
    const { encryptSetting } = await import('./integrations')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    const now = new Date()
    await seed.database
      .insert(user)
      .values({ ...owner, emailVerified: true, createdAt: now, updatedAt: now, role: 'requester' })
      .run()
    await seed.addWorkspaceMember(owner.id, 'owner')
    await seed.createStoreConnection(
      {
        id: wooConnection,
        provider: 'woocommerce',
        shop: 'https://shop.example.com',
        webhookId: '42',
        credentialsJson: JSON.stringify(encryptSetting({ consumerKey: 'ck_test', consumerSecret: 'cs_test', webhookSecret })),
      },
      Date.now(),
    )
    await seed.close()
  })

  afterEach(async () => {
    vi.useRealTimers()
    delete process.env.DATA_DIR
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  /** Holds the clock inside one minute, since the limiter's windows follow the clock and a test that crossed a minute would start a new one. */
  function holdTheClock() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  }

  async function wooLines() {
    const { app } = await import('./app')
    const { repository } = (await (await app()).storeWebhookTarget(wooConnection))!.runtime
    const { storeOrderLines } = await import('../db/schema')
    const lines = await repository.database.select().from(storeOrderLines).all()
    return lines
      .map(({ orderId, lineId, orderNumber, productId, title, quantity }) => ({ orderId, lineId, orderNumber, productId, title, quantity }))
      .sort((a, b) => a.title.localeCompare(b.title))
  }

  it('records each line of a paid order signed with the secret STL Quest chose', async () => {
    const response = await receive(wooDelivery())

    expect({ status: response.status, lines: await wooLines() }).toEqual({
      status: 204,
      lines: [
        { orderId: '727', lineId: '315', orderNumber: '#727', productId: '93', title: 'Articulated Dragon - Red', quantity: 2 },
        { orderId: '727', lineId: '316', orderNumber: '#727', productId: '94', title: 'Cable Clip Set', quantity: 3 },
        { orderId: '727', lineId: '317', orderNumber: '#727', productId: '95', title: 'Sticker', quantity: 1 },
      ],
    })
  })

  it('makes a request of each line for the buyer it is billed to, linking the order on the site and picking its material', async () => {
    const { app } = await import('./app')
    const { repository } = (await (await app()).storeWebhookTarget(wooConnection))!.runtime
    await repository.changeInventory('consumables', (current) => [
      ...current,
      { id: 'pla-red', kind: 'filament', name: 'PLA · Red', pricePerKg: 20 },
      { id: 'pla-blue', kind: 'filament', name: 'PLA · Blue', pricePerKg: 20 },
    ])
    await repository.setStoreProductLink(wooConnection, { productId: '95', printed: false }, Date.now())

    expect((await receive(wooDelivery())).status).toBe(204)
    expect((await receive(wooDelivery())).status).toBe(204)

    const contact = { name: 'Jon Doe', email: 'jon@example.com' }
    const sourceUrl = 'https://shop.example.com/wp-admin/post.php?post=727&action=edit'
    expect((await repository.listRequests()).sort((a, b) => a.name.localeCompare(b.name))).toMatchObject([
      {
        name: 'Articulated Dragon - Red',
        quantity: 2,
        contact,
        sourceUrl,
        notes: 'WooCommerce order #727\nColour: Red',
        materialId: 'pla-red',
      },
      { name: 'Cable Clip Set', quantity: 3, contact, sourceUrl, notes: 'WooCommerce order #727' },
    ])
  })

  it('records an order once, however many times it is updated after it was paid', async () => {
    await receive(wooDelivery())

    const completed = await receive(wooDelivery({ ...wooOrder, status: 'completed' }))

    expect({ status: completed.status, lines: (await wooLines()).length }).toEqual({ status: 204, lines: 3 })
  })

  it('acknowledges and drops an order that is not paid yet', async () => {
    const response = await receive(wooDelivery({ ...wooOrder, status: 'pending' }))

    expect({ status: response.status, lines: await wooLines() }).toEqual({ status: 204, lines: [] })
  })

  it('acknowledges and drops a signed delivery of another topic', async () => {
    const response = await receive(wooDelivery(wooOrder, { topic: 'order.created' }))

    expect({ status: response.status, lines: await wooLines() }).toEqual({ status: 204, lines: [] })
  })

  it('refuses a delivery signed with another secret, or with the API key', async () => {
    const statuses = [
      (await receive(wooDelivery(wooOrder, { secret: 'someone-else' }))).status,
      (await receive(wooDelivery(wooOrder, { secret: 'cs_test' }))).status,
    ]

    expect({ statuses, lines: await wooLines() }).toEqual({ statuses: [401, 401], lines: [] })
  })

  it('answers the unsigned ping WooCommerce sends when the webhook is saved, and only for its own webhook', async () => {
    const ping = async (body: string) => {
      const request = new Request(`http://localhost/api/stores/woocommerce/${wooConnection}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      })
      return (await receive({ request, provider: 'woocommerce', connection: wooConnection })).status
    }

    expect({
      statuses: [await ping('webhook_id=42'), await ping('webhook_id=43'), await ping('webhook_id=42&x=1')],
      lines: await wooLines(),
    }).toEqual({ statuses: [200, 401, 401], lines: [] })
  })

  it('takes every signed delivery of a busy minute, since WooCommerce never sends a refused one again', async () => {
    const statuses = new Set<number>()
    for (let update = 0; update < 130; update++) statuses.add((await receive(wooDelivery({ ...wooOrder, status: 'on-hold' }))).status)

    const paid = await receive(wooDelivery())

    expect({ statuses: [...statuses], paid: paid.status, lines: (await wooLines()).length }).toEqual({
      statuses: [204],
      paid: 204,
      lines: 3,
    })
  })

  it('turns unsigned deliveries away for the rest of the minute once a connection has refused too many, but still takes signed ones', async () => {
    holdTheClock()
    for (let attempt = 0; attempt < 120; attempt++) await receive(wooDelivery(wooOrder, { secret: 'someone-else' }))

    const forged = await receive(wooDelivery(wooOrder, { secret: 'someone-else' }))
    const signed = await receive(wooDelivery())

    expect({
      forged: forged.status,
      retryAfter: Number(forged.headers.get('retry-after')) > 0,
      signed: signed.status,
      lines: (await wooLines()).length,
    }).toEqual({ forged: 429, retryAfter: true, signed: 204, lines: 3 })
  })

  it.each([
    ['under another provider', () => ({ ...wooDelivery(), provider: 'shopify' })],
    ['over the size limit', () => wooDelivery('x'.repeat(2 * 1024 * 1024 + 1))],
  ])('counts each delivery %s as a refusal toward the limit', async (_kind, refused) => {
    holdTheClock()
    for (let attempt = 0; attempt < 120; attempt++) await receive(refused())

    expect((await receive(refused())).status).toBe(429)
  })

  it('answers a signed body that is not JSON with 400 even once the limit is reached, as the store sent it', async () => {
    holdTheClock()
    for (let attempt = 0; attempt < 120; attempt++) await receive(wooDelivery(wooOrder, { secret: 'someone-else' }))

    expect((await receive(wooDelivery('not json'))).status).toBe(400)
  })

  it('refuses a delivery for the connection under another provider', async () => {
    const response = await receive({ ...wooDelivery(), provider: 'shopify' })

    expect(response.status).toBe(401)
  })
})
