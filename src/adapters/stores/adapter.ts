import type { StoreOrder } from '../../core/storeOrders'

/** A store's API refused or could not be reached; `message` is what it said, for the person connecting it. */
export class StoreRequestError extends Error {}

/** What a person types to connect a store; each provider reads the fields it uses. */
export type StoreCredentialInput = { clientId: string; clientSecret: string; accessToken?: string }

/**
 * One online store platform: how its webhooks are signed and what they carry, and how a webhook is set up and removed.
 * `Credentials` are what the connection keeps, encrypted.
 */
export type StoreAdapter<Credentials> = {
  credentials(input: StoreCredentialInput): Credentials
  /** Whether the store signed this delivery with the connection's secret. */
  verify(headers: Headers, body: Uint8Array, credentials: Credentials): boolean
  /** Whether a signed delivery is a paid order; any other delivery is acknowledged and dropped. */
  paid(headers: Headers): boolean
  /** The paid order a delivery carries, or undefined when it is not one the adapter can read. */
  order(json: unknown): StoreOrder | undefined
  /** Points the store's paid-order webhook at `url`; throws `StoreRequestError` when the store refuses. */
  register(shop: string, credentials: Credentials, url: string): Promise<{ webhookId: string }>
  unregister(shop: string, credentials: Credentials, webhookId: string): Promise<void>
}
