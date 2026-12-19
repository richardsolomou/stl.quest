import type { StoreOrder } from '../../core/storeOrders'
import type { OutboundAgents } from '../outbound'

/** A store's API refused or could not be reached; `message` is what it said, for the person connecting it. */
export class StoreRequestError extends Error {}

/**
 * One online store platform: how its webhooks are signed and what they carry, and how a webhook is set up and removed.
 * `Credentials` are what the connection keeps, encrypted. `agents`, when given, are the only way to reach the store, so
 * a hosted workspace cannot point STL Quest at a private network.
 */
export type StoreAdapter<Credentials> = {
  /** Whether the store signed this delivery with the connection's secret. */
  verify(headers: Headers, body: Uint8Array, credentials: Credentials): boolean
  /** Whether a signed delivery is a paid order; any other delivery is acknowledged and dropped. */
  paid(headers: Headers, json: unknown): boolean
  /** The paid order a delivery carries, or undefined when it is not one the adapter can read. */
  order(json: unknown): StoreOrder | undefined
  /**
   * Points the store's paid-order webhook at `url`; throws `StoreRequestError` when the store refuses. Returns the
   * credentials to keep when setting it up added one, such as a signing secret STL Quest chose.
   */
  register(
    shop: string,
    credentials: Credentials,
    url: string,
    agents?: OutboundAgents,
  ): Promise<{ webhookId: string; credentials?: Credentials }>
  unregister(shop: string, credentials: Credentials, webhookId: string, agents?: OutboundAgents): Promise<void>
}
