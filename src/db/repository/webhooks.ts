import { isWebhookEventType, type WebhookEndpoint, type WebhookEventType, type WebhookSentType } from '../../core/webhooks'
import type { webhookEndpoints } from '../schema'

/** A pending delivery whose attempt is due, with the event it sends; where it goes comes with its claim. */
export type DueWebhookDelivery = {
  id: string
  endpointId: string
  /** Every attempt it has had, resends included; a claim or a record names the attempt by this count. */
  attempts: number
  /** The attempts made before its latest resend; the attempts since then are its current run. */
  attemptBase: number
  event: { id: string; type: WebhookSentType; createdAt: number; data: unknown }
}

/** Where a claimed attempt goes, read when it is claimed so a switched-off or deleted endpoint gets nothing. */
export type WebhookDestination = { url: string; secretEncrypted: string }

/** What an attempt did to its delivery: delivered, to be retried at `retryAt`, or failed for good. */
export type WebhookAttemptRecord = {
  outcome: 'succeeded' | 'retry' | 'failed'
  retryAt?: number
  responseStatus?: number
  durationMs: number
  error?: string
}

/** The event types stored for an endpoint; any the contract no longer has are dropped. */
export function webhookEndpointEvents(eventsJson: string): WebhookEventType[] {
  try {
    const parsed: unknown = JSON.parse(eventsJson)
    return Array.isArray(parsed) ? parsed.filter(isWebhookEventType) : []
  } catch {
    return []
  }
}

export function mapWebhookEndpoint(row: typeof webhookEndpoints.$inferSelect): WebhookEndpoint {
  return {
    id: row.id,
    url: row.url,
    events: webhookEndpointEvents(row.eventsJson),
    enabled: row.enabled,
    failingSince: row.failingSince ?? undefined,
    switchedOffAt: row.switchedOffAt ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}
