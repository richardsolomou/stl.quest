import crypto from 'node:crypto'
import { z } from 'zod'
import type { StoreOrder } from '../../core/storeOrders'
import { StoreRequestError, type StoreAdapter } from './adapter'

/** Pinned so a change to the Admin API cannot change what STL Quest sends; Shopify supports each version for a year. */
export const SHOPIFY_API_VERSION = '2026-10'
const TIMEOUT_MS = 10_000

/**
 * A Shopify app's credentials. The client secret signs the webhooks Shopify sends; an app made in the store admin
 * before 2026 also has a lasting Admin API access token, and an app made in the Dev Dashboard gets a short-lived one
 * from its client ID and secret instead.
 */
export type ShopifyCredentials = { clientId: string; clientSecret: string; accessToken?: string }

const id = z
  .union([z.number().nonnegative(), z.string().min(1).max(64)])
  .transform((value) => (typeof value === 'number' ? value.toFixed(0) : value))
const text = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => value?.trim().slice(0, max) ?? '')

/** The exact ID from a `gid://shopify/<Type>/<id>`, since a numeric ID past 2^53 loses digits when JSON is parsed. */
const gid = z
  .string()
  .max(128)
  .nullish()
  .transform((value) => /^gid:\/\/shopify\/\w+\/(\d+)$/.exec(value ?? '')?.[1])

const person = z
  .object({ first_name: text(128), last_name: text(128), name: text(256), email: text(320) })
  .partial()
  .nullish()
  .catch(undefined)

const orderSchema = z.object({
  id,
  admin_graphql_api_id: gid,
  name: text(64),
  email: text(320),
  contact_email: text(320),
  customer: person,
  billing_address: person,
  shipping_address: person,
  line_items: z.array(
    z.object({
      id,
      admin_graphql_api_id: gid,
      product_id: id.nullish(),
      title: text(256),
      variant_title: text(256),
      quantity: z.number().int().min(0),
      properties: z
        .array(
          z.object({
            name: text(128),
            value: z
              .union([z.string(), z.number()])
              .nullish()
              .transform((value) =>
                String(value ?? '')
                  .trim()
                  .slice(0, 512),
              ),
          }),
        )
        .nullish()
        .catch(undefined),
    }),
  ),
})

type Person = z.infer<typeof person>

function personName(who: Person) {
  return [who?.first_name, who?.last_name].filter(Boolean).join(' ') || who?.name || ''
}

/** Who bought the order: its email, and the customer's name, or the name on its billing or shipping address. */
function shopifyBuyer(order: z.infer<typeof orderSchema>) {
  const email = order.email || order.contact_email || order.customer?.email || ''
  const name = personName(order.customer) || personName(order.billing_address) || personName(order.shipping_address)
  return email && name ? { buyer: { name, email } } : {}
}

/**
 * What the buyer chose for a line: the variant's options, which Shopify joins with ` / ` and does not name, then the
 * properties the storefront asked for. A property whose name starts with `_` is the storefront's own, hidden from the buyer.
 */
function shopifyOptions(line: z.infer<typeof orderSchema>['line_items'][number]) {
  const options = [
    ...(line.variant_title ? line.variant_title.split(' / ').map((value) => ({ name: '', value: value.trim() })) : []),
    ...(line.properties ?? []).filter(({ name, value }) => name && value && !name.startsWith('_')),
  ].filter(({ value }) => value)
  return options.length ? { options } : {}
}

/** The products a Shopify paid order names, by their exact IDs, with who bought them and what they chose. */
export function shopifyOrder(json: unknown): StoreOrder | undefined {
  const parsed = orderSchema.safeParse(json)
  if (!parsed.success) return undefined
  const order = parsed.data
  const orderId = order.admin_graphql_api_id ?? order.id
  return {
    id: orderId,
    number: order.name || `#${orderId}`,
    ...shopifyBuyer(order),
    lines: order.line_items
      .filter((line) => line.quantity > 0)
      .map((line) => ({
        id: line.admin_graphql_api_id ?? line.id,
        ...(line.product_id && { productId: line.product_id }),
        title: line.title || line.id,
        ...(line.variant_title && { variantTitle: line.variant_title }),
        quantity: line.quantity,
        ...shopifyOptions(line),
      })),
  }
}

/** Whether Shopify signed the body with the app's client secret, as its `X-Shopify-Hmac-Sha256` header says. */
export function verifyShopifyWebhook(headers: Headers, body: Uint8Array, { clientSecret }: ShopifyCredentials) {
  const signature = Buffer.from(headers.get('x-shopify-hmac-sha256') ?? '', 'base64')
  const expected = crypto.createHmac('sha256', clientSecret).update(body).digest()
  return signature.length === expected.length && crypto.timingSafeEqual(signature, expected)
}

/** Reaches a shop's Admin API; tests point it at a fake server. */
export type ShopifyOrigin = (shop: string) => string
const shopOrigin: ShopifyOrigin = (shop) => `https://${shop}`

async function send(url: string, init: RequestInit) {
  let response: Response
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    throw new StoreRequestError(error instanceof Error ? error.message : String(error))
  }
  const body = (await response.json().catch(() => undefined)) as Record<string, unknown> | undefined
  if (!response.ok) {
    const detail = body?.error_description ?? body?.errors ?? body?.error
    throw new StoreRequestError(`${response.status} ${typeof detail === 'string' ? detail : response.statusText}`.trim())
  }
  return body ?? {}
}

/**
 * The app's Admin API token: the lasting one it was given, else a 24-hour one from the client credentials grant, which
 * works for a Dev Dashboard app the store's own organization made.
 */
async function accessToken(shop: string, credentials: ShopifyCredentials, origin: ShopifyOrigin) {
  if (credentials.accessToken) return credentials.accessToken
  const body = await send(`${origin(shop)}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
    }),
  })
  if (typeof body.access_token !== 'string') throw new StoreRequestError('Shopify sent no access token')
  return body.access_token
}

async function graphql<T>(shop: string, credentials: ShopifyCredentials, origin: ShopifyOrigin, query: string, variables: object) {
  const token = await accessToken(shop, credentials, origin)
  const body = await send(`${origin(shop)}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
    body: JSON.stringify({ query, variables }),
  })
  const errors = body.errors as { message?: string }[] | undefined
  if (errors?.length) throw new StoreRequestError(errors.map((error) => error.message).join('; '))
  return body.data as T
}

type UserErrors = { userErrors: { message: string }[] }

function assertNoUserErrors(result: UserErrors | undefined) {
  if (!result) throw new StoreRequestError('Shopify sent no result')
  if (result.userErrors.length) throw new StoreRequestError(result.userErrors.map((error) => error.message).join('; '))
}

const CREATE_WEBHOOK = `mutation webhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
    webhookSubscription { id }
    userErrors { field message }
  }
}`

const DELETE_WEBHOOK = `mutation webhookSubscriptionDelete($id: ID!) {
  webhookSubscriptionDelete(id: $id) {
    deletedWebhookSubscriptionId
    userErrors { field message }
  }
}`

export function shopifyAdapter(origin: ShopifyOrigin = shopOrigin): StoreAdapter<ShopifyCredentials> {
  return {
    verify: verifyShopifyWebhook,
    paid: (headers) => headers.get('x-shopify-topic') === 'orders/paid',
    order: shopifyOrder,
    async register(shop, credentials, url) {
      const data = await graphql<{ webhookSubscriptionCreate?: UserErrors & { webhookSubscription?: { id: string } } }>(
        shop,
        credentials,
        origin,
        CREATE_WEBHOOK,
        { topic: 'ORDERS_PAID', webhookSubscription: { uri: url } },
      )
      assertNoUserErrors(data.webhookSubscriptionCreate)
      const webhookId = data.webhookSubscriptionCreate?.webhookSubscription?.id
      if (!webhookId) throw new StoreRequestError('Shopify sent no webhook')
      return { webhookId }
    },
    async unregister(shop, credentials, webhookId) {
      const data = await graphql<{ webhookSubscriptionDelete?: UserErrors }>(shop, credentials, origin, DELETE_WEBHOOK, { id: webhookId })
      assertNoUserErrors(data.webhookSubscriptionDelete)
    },
  }
}
