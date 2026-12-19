import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { z } from 'zod'
import type { StoreOrder } from '../../core/storeOrders'
import type { OutboundAgents } from '../outbound'
import { StoreRequestError, type StoreAdapter } from './adapter'

const TIMEOUT_MS = 10_000

/**
 * A WooCommerce site's REST API keys, and the secret STL Quest chose to sign the webhook it set up. The keys only reach
 * the API; WooCommerce signs each delivery with the webhook's secret.
 */
export type WooCommerceCredentials = { consumerKey: string; consumerSecret: string; webhookSecret?: string }

/** Orders count as paid once WooCommerce moves them to processing, or straight to completed. */
const PAID_STATUSES = new Set(['processing', 'completed'])

const id = z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,20}$/)]).transform(String)
const text = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => value?.trim().slice(0, max) ?? '')

const orderSchema = z.object({
  id,
  number: text(64),
  status: z.string().max(64),
  line_items: z.array(
    z.object({
      id,
      product_id: id.nullish(),
      name: text(256),
      quantity: z.number().int().min(0),
    }),
  ),
})

/** The products a WooCommerce order names, by their IDs. */
export function wooCommerceOrder(json: unknown): StoreOrder | undefined {
  const parsed = orderSchema.safeParse(json)
  if (!parsed.success) return undefined
  const order = parsed.data
  return {
    id: order.id,
    number: `#${order.number || order.id}`,
    lines: order.line_items
      .filter((line) => line.quantity > 0)
      .map((line) => ({
        id: line.id,
        // A line keeps product 0 once its product is deleted.
        ...(line.product_id && line.product_id !== '0' && { productId: line.product_id }),
        title: line.name || line.id,
        quantity: line.quantity,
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

/** Whether WooCommerce signed the body with the webhook's secret, as its `X-WC-Webhook-Signature` header says. */
export function verifyWooCommerceWebhook(headers: Headers, body: Uint8Array, { webhookSecret }: WooCommerceCredentials) {
  if (!webhookSecret) return false
  const signature = Buffer.from(headers.get('x-wc-webhook-signature') ?? '', 'base64')
  const expected = crypto.createHmac('sha256', webhookSecret).update(body).digest()
  return signature.length === expected.length && crypto.timingSafeEqual(signature, expected)
}

/** One REST API call, authenticated with the keys over Basic auth, which WooCommerce takes over https. */
function send(
  site: string,
  path: string,
  credentials: WooCommerceCredentials,
  init: { method: string; body?: object },
  agents?: OutboundAgents,
) {
  const url = new URL(`${site}/wp-json/wc/v3${path}`)
  const secure = url.protocol === 'https:'
  const body = init.body && JSON.stringify(init.body)
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const request = (secure ? https : http).request(
      url,
      {
        method: init.method,
        agent: secure ? agents?.httpsAgent : agents?.httpAgent,
        timeout: TIMEOUT_MS,
        headers: {
          accept: 'application/json',
          authorization: `Basic ${Buffer.from(`${credentials.consumerKey}:${credentials.consumerSecret}`).toString('base64')}`,
          ...(body && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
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
    request.on('timeout', () => request.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} seconds`)))
    request.on('error', (error) => reject(new StoreRequestError(error.message)))
    request.end(body)
  })
}

export function wooCommerceAdapter(): StoreAdapter<WooCommerceCredentials> {
  return {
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
      )
      if (typeof webhook.id !== 'number' && typeof webhook.id !== 'string') throw new StoreRequestError('WooCommerce sent no webhook')
      return { webhookId: String(webhook.id), credentials: { ...credentials, webhookSecret } }
    },
    async unregister(site, credentials, webhookId, agents) {
      await send(site, `/webhooks/${encodeURIComponent(webhookId)}?force=true`, credentials, { method: 'DELETE' }, agents)
    },
  }
}
