import crypto from 'node:crypto'
import https from 'node:https'
import { z } from 'zod'
import type { StoreOrder } from '../../core/storeOrders'
import { StoreRequestError, storeText as text, type StoreAdapter, type StoreAgents } from './adapter'

const TIMEOUT_MS = 10_000
/** A webhook reply is a few KB; a site that sends more is not one STL Quest keeps reading. */
const MAX_REPLY_BYTES = 256 * 1024

/**
 * A WooCommerce site's REST API keys, and the secret STL Quest chose to sign the webhook it set up. The keys only reach
 * the API; WooCommerce signs each delivery with the webhook's secret.
 */
export type WooCommerceCredentials = { consumerKey: string; consumerSecret: string; webhookSecret?: string }

/** Orders count as paid once WooCommerce moves them to processing, or straight to completed. */
const PAID_STATUSES = new Set(['processing', 'completed'])

const id = z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,20}$/)]).transform(String)

const meta = z.object({ key: text(255), display_key: text(255), display_value: z.unknown() })

const orderSchema = z.object({
  id,
  number: text(64),
  billing: z
    .object({ first_name: text(128), last_name: text(128), email: text(320) })
    .partial()
    .nullish()
    .catch(undefined),
  line_items: z.array(
    z.object({
      id,
      product_id: id.nullish(),
      name: text(256),
      quantity: z.number().int().min(0),
      meta_data: z.array(meta.nullable().catch(null)).nullish().catch(undefined),
    }),
  ),
})

/** Who bought the order: the email and name it is billed to. */
function wooCommerceBuyer({ billing }: z.infer<typeof orderSchema>) {
  const email = billing?.email ?? ''
  const name = [billing?.first_name, billing?.last_name].filter(Boolean).join(' ')
  return email && name ? { buyer: { name, email } } : {}
}

/**
 * What the buyer chose for a line: the variation's attributes and any fields the shop added, by the names the buyer saw.
 * A key that starts with `_` is WooCommerce's or a plugin's own, hidden from the buyer.
 */
function wooCommerceOptions(line: z.infer<typeof orderSchema>['line_items'][number]) {
  const options = (line.meta_data ?? []).flatMap((entry) =>
    entry && !entry.key.startsWith('_') && typeof entry.display_value === 'string' && entry.display_value.trim()
      ? [{ name: (entry.display_key || entry.key).slice(0, 255), value: entry.display_value.trim().slice(0, 1024) }]
      : [],
  )
  return options.length ? { options } : {}
}

/** The products a WooCommerce order names, by their IDs, with who bought them and what they chose. */
export function wooCommerceOrder(json: unknown): StoreOrder | undefined {
  const parsed = orderSchema.safeParse(json)
  if (!parsed.success) return undefined
  const order = parsed.data
  return {
    id: order.id,
    number: `#${order.number || order.id}`,
    ...wooCommerceBuyer(order),
    lines: order.line_items
      .filter((line) => line.quantity > 0)
      .map((line) => ({
        id: line.id,
        // A line keeps product 0 once its product is deleted.
        ...(line.product_id && line.product_id !== '0' && { productId: line.product_id }),
        title: line.name || line.id,
        quantity: line.quantity,
        ...wooCommerceOptions(line),
      })),
  }
}

/**
 * Whether a delivery is an order that became paid: WooCommerce sends `order.updated` on every change, so the order's
 * status decides. A cash-on-delivery order counts once processing, as the store starts on it then.
 */
export function wooCommercePaid(headers: Headers, json: unknown) {
  if (headers.get('x-wc-webhook-topic') !== 'order.updated') return false
  const status = (json as { status?: unknown } | null)?.status
  return typeof status === 'string' && PAID_STATUSES.has(status)
}

/** Whether the body is the unsigned ping WooCommerce sends the webhook when it is saved: `webhook_id=` and its ID. */
export function wooCommercePing(body: Uint8Array, webhookId: string) {
  return new TextDecoder().decode(body) === `webhook_id=${webhookId}`
}

/** Whether WooCommerce signed the body with the webhook's secret, as its `X-WC-Webhook-Signature` header says. */
export function verifyWooCommerceWebhook(headers: Headers, body: Uint8Array, { webhookSecret }: WooCommerceCredentials) {
  if (!webhookSecret) return false
  const signature = Buffer.from(headers.get('x-wc-webhook-signature') ?? '', 'base64')
  const expected = crypto.createHmac('sha256', webhookSecret).update(body).digest()
  return signature.length === expected.length && crypto.timingSafeEqual(signature, expected)
}

/**
 * One REST API call, authenticated with the keys over Basic auth, which WooCommerce takes only over https. The whole call
 * ends within `timeoutMs` and reads at most `MAX_REPLY_BYTES`, so a site that answers slowly or without end costs nothing.
 */
function send(
  site: string,
  path: string,
  credentials: WooCommerceCredentials,
  init: { method: string; body?: object },
  agents: StoreAgents | undefined,
  timeoutMs: number,
) {
  const url = new URL(`${site}/wp-json/wc/v3${path}`)
  if (url.protocol !== 'https:') return Promise.reject(new StoreRequestError('the site must be an https:// address'))
  const body = init.body && JSON.stringify(init.body)
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const request = https.request(
      url,
      {
        method: init.method,
        agent: agents?.httpsAgent,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: 'application/json',
          authorization: `Basic ${Buffer.from(`${credentials.consumerKey}:${credentials.consumerSecret}`).toString('base64')}`,
          ...(body && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_REPLY_BYTES) return request.destroy(new Error(`the site answered with more than ${MAX_REPLY_BYTES / 1024} KB`))
          chunks.push(chunk)
        })
        response.on('error', (error) => reject(new StoreRequestError(error.message)))
        response.on('end', () => {
          let json: Record<string, unknown> | undefined
          try {
            json = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
          } catch {
            json = undefined
          }
          const status = response.statusCode ?? 0
          if (status >= 200 && status < 300 && json) return resolve(json)
          const detail = typeof json?.message === 'string' ? json.message : response.statusMessage
          reject(new StoreRequestError(`${status} ${detail ?? ''}`.trim()))
        })
      },
    )
    request.on('error', (error) =>
      reject(new StoreRequestError(error.name === 'AbortError' ? `no answer within ${timeoutMs / 1000} seconds` : error.message)),
    )
    request.end(body)
  })
}

/** `timeoutMs` bounds each whole call to the site. */
export function wooCommerceAdapter({ timeoutMs = TIMEOUT_MS } = {}): StoreAdapter<WooCommerceCredentials> {
  return {
    ping: wooCommercePing,
    verify: verifyWooCommerceWebhook,
    paid: wooCommercePaid,
    order: wooCommerceOrder,
    async register(site, credentials, url, agents) {
      const webhookSecret = crypto.randomBytes(32).toString('base64url')
      const webhook = await send(
        site,
        '/webhooks',
        credentials,
        {
          method: 'POST',
          body: { name: 'STL Quest paid orders', topic: 'order.updated', delivery_url: url, secret: webhookSecret, status: 'active' },
        },
        agents,
        timeoutMs,
      )
      if (typeof webhook.id !== 'number' && typeof webhook.id !== 'string') throw new StoreRequestError('WooCommerce sent no webhook')
      return { webhookId: String(webhook.id), credentials: { ...credentials, webhookSecret } }
    },
    async unregister(site, credentials, webhookId, agents) {
      await send(site, `/webhooks/${encodeURIComponent(webhookId)}?force=true`, credentials, { method: 'DELETE' }, agents, timeoutMs)
    },
  }
}
