import { storeAdapters } from '../adapters/stores'
import { isStoreProvider } from '../core/storeOrders'
import { app } from './app'
import { ingestProblem } from './ingest'
import { logger } from './logger'
import { serverMessages } from './locale'
import { fixedWindowLimiter } from './rateLimit'
import { readLimitedBody } from './readLimitedBody'
import { copyStoreModelsLater } from './storeModels'
import { storeCredentials } from './stores'

/** A store order with hundreds of lines stays well under this. */
const MAX_ORDER_BYTES = 2 * 1024 * 1024
/** Stores send one delivery per paid order, and retry; this leaves room for a sale. */
const takeDelivery = fixedWindowLimiter(120, 60_000)

/**
 * Receives a store's webhook for the connection its URL names. Only a delivery the store signed with the connection's
 * secret is parsed; a paid order's lines are recorded and become requests, and anything else the store sends is acknowledged and dropped so
 * it stops retrying. An unknown connection answers like a bad signature before its body is read, so the URL alone tells
 * nothing and a made-up one costs one lookup.
 */
export async function receiveStoreWebhook(request: Request, provider: string, connectionId: string) {
  const text = serverMessages().server.stores
  const limit = takeDelivery(connectionId)
  if (!limit.allowed) return ingestProblem(429, text.rateLimited, { 'Retry-After': String(limit.retryAfterSeconds) })
  const target = isStoreProvider(provider) ? await (await app()).storeWebhookTarget(connectionId) : undefined
  if (!target || target.connection.provider !== provider) return ingestProblem(401, text.invalidSignature)
  const body = await readLimitedBody(request, MAX_ORDER_BYTES)
  if (!body) return ingestProblem(413, text.tooLarge(MAX_ORDER_BYTES / 1024 / 1024))
  const adapter = storeAdapters[target.connection.provider]
  if (!adapter.verify(request.headers, body, storeCredentials(target.connection))) return ingestProblem(401, text.invalidSignature)
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder().decode(body))
  } catch {
    return ingestProblem(400, text.invalid)
  }
  if (!adapter.paid(request.headers)) return new Response(null, { status: 204 })
  const order = adapter.order(json)
  // Refusing it would only bring the same body back until the store gave up on the webhook, so it is reported instead.
  if (!order)
    logger.warn(
      { event: 'store_order_unreadable', provider: target.connection.provider },
      'a signed paid order did not have the expected shape',
    )
  else
    void copyStoreModelsLater(
      target.runtime,
      await target.runtime.service.receiveStoreOrder(connectionId, target.connection.provider, order),
    )
  return new Response(null, { status: 204 })
}
