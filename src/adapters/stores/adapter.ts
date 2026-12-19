import { z } from 'zod'
import type { StoreOrder } from '../../core/storeOrders'
import type { Agent } from 'node:https'

/** A text field of a store's order, trimmed and cut to `max` characters; a missing one reads as empty. */
export const storeText = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => value?.trim().slice(0, max) ?? '')

/** How STL Quest reaches a store's API: the hosted service passes agents that refuse private networks. */
export type StoreAgents = { httpsAgent: Agent }

/** A store's API refused or could not be reached; `message` is what it said, for the person connecting it. */
export class StoreRequestError extends Error {}

/**
 * One online store platform: how its webhooks are signed and what they carry, and how a webhook is set up and removed.
 * `Credentials` are what the connection keeps, encrypted. `agents`, when given, are the only way to reach the store, so
 * a hosted workspace cannot point STL Quest at a private network.
 */
export type StoreAdapter<Credentials> = {
  /**
   * Whether an unsigned delivery is the store checking that the connection's webhook `webhookId` answers, as it does when
   * the webhook is saved. It is answered 200 and nothing is recorded.
   */
  ping?(body: Uint8Array, webhookId: string): boolean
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
    agents?: StoreAgents,
  ): Promise<{ webhookId: string; credentials?: Credentials }>
  unregister(shop: string, credentials: Credentials, webhookId: string, agents?: StoreAgents): Promise<void>
}
