import { requestTag } from './request'
import type { PrintRequest } from './types'
import { isReadyStatus, statusById, workflow, type StatusId } from './workflow'

/**
 * The events a workspace can send to its webhook endpoints. They are their own versioned contract for outside callers,
 * mapped from what changed, not the realtime channel's `AppEvent`: additions are fine, renames and removals are breaking.
 */
export const WEBHOOK_EVENT_TYPES = [
  'request.created',
  'request.updated',
  'request.archived',
  'request.deleted',
  'copies.moved',
  'copies.ready',
  'plate.finished',
  'plate.failed',
] as const
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number]

export function isWebhookEventType(value: unknown): value is WebhookEventType {
  return (WEBHOOK_EVENT_TYPES as readonly unknown[]).includes(value)
}

/** What **Send test event** posts to one endpoint, whatever events it asks for; nothing else sends it. */
export const WEBHOOK_TEST_EVENT_TYPE = 'webhook.test'
/** Every type a delivery can carry: the events endpoints ask for, and the test event. */
export type WebhookSentType = WebhookEventType | typeof WEBHOOK_TEST_EVENT_TYPE

/** How many times a delivery is tried, the first included, before it fails. */
export const WEBHOOK_MAX_ATTEMPTS = 8
/** How long after each failed attempt the next one waits: about a day from the first attempt to the last. */
export const WEBHOOK_RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  5 * 3_600_000,
  8 * 3_600_000,
  8 * 3_600_000,
] as const
/** An attempt that has not received a response by then fails as a timeout and is retried. */
export const WEBHOOK_TIMEOUT_MS = 10_000
/** An endpoint whose every attempt has failed for this long is switched off. */
export const WEBHOOK_SWITCH_OFF_AFTER_MS = 3 * 24 * 3_600_000
/** How long deliveries stay in the delivery log. */
export const WEBHOOK_DELIVERY_RETENTION_MS = 30 * 24 * 3_600_000
export const MAX_WEBHOOK_ENDPOINTS = 10
export const MAX_WEBHOOK_URL_LENGTH = 2_000

/** What one attempt got back: an HTTP response, or no response at all. */
export type WebhookAttemptResult =
  | { kind: 'response'; status: number; durationMs: number }
  | { kind: 'timeout' | 'network'; durationMs: number }

/**
 * Whether an attempt delivered the event, should be tried again, or failed for good: a 2xx response delivers it;
 * network errors, timeouts, 5xx, and 429 are retried until the attempts run out; any other response fails at once.
 */
export function webhookAttemptOutcome(result: WebhookAttemptResult, attempt: number): 'succeeded' | 'retry' | 'failed' {
  if (result.kind === 'response' && result.status >= 200 && result.status < 300) return 'succeeded'
  const retryable = result.kind !== 'response' || result.status >= 500 || result.status === 429
  return retryable && attempt < WEBHOOK_MAX_ATTEMPTS ? 'retry' : 'failed'
}

/** When the attempt after failed attempt number `attempt` is due. */
export function webhookRetryAt(attempt: number, failedAt: number) {
  return failedAt + WEBHOOK_RETRY_DELAYS_MS[Math.min(attempt, WEBHOOK_RETRY_DELAYS_MS.length) - 1]
}

/** A result's class for telemetry and the delivery log, never the response itself. */
export function webhookStatusClass(result: WebhookAttemptResult) {
  if (result.kind !== 'response') return result.kind
  return `${Math.min(Math.max(Math.floor(result.status / 100), 1), 5)}xx` as '1xx' | '2xx' | '3xx' | '4xx' | '5xx'
}

/** Whether an endpoint failing every attempt since `failingSince` has failed long enough to be switched off. */
export function webhookSwitchOffDue(failingSince: number | undefined, now: number) {
  return failingSince !== undefined && now - failingSince >= WEBHOOK_SWITCH_OFF_AFTER_MS
}

/** An endpoint URL's parsed form when it is one STL Quest posts to: http or https, with no credentials in it. */
export function parseWebhookUrl(value: string): URL | undefined {
  if (typeof value !== 'string' || value.length > MAX_WEBHOOK_URL_LENGTH) return undefined
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return undefined
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return undefined
  return url
}

/** The event types an endpoint asks for, once each, in the contract's order; undefined when any is unknown or none is. */
export function webhookEventSelection(values: unknown): WebhookEventType[] | undefined {
  if (!Array.isArray(values) || values.length === 0 || !values.every(isWebhookEventType)) return undefined
  return WEBHOOK_EVENT_TYPES.filter((type) => values.includes(type))
}

/** An endpoint the server has checked and given an encrypted signing secret, ready to store. */
export type NewWebhookEndpoint = { id: string; url: string; events: WebhookEventType[]; secretEncrypted: string }

export type WebhookEndpoint = {
  id: string
  url: string
  events: WebhookEventType[]
  enabled: boolean
  /** The first failed attempt since the last delivered one. */
  failingSince?: number
  /** When STL Quest switched the endpoint off for failing, as opposed to an admin turning it off. */
  switchedOffAt?: number
  createdAt: number
  updatedAt: number
}

type Stage = { id: StatusId; name: string }
type Timestamp = string

/** A request as outside callers see it: its public fields and how many copies sit in each stage, never storage paths. */
export type WebhookRequest = {
  id: string
  number: number
  tag: string
  name: string
  quantity: number
  stages: Record<StatusId, number>
  notes: string | null
  source_url: string | null
  print_type: 'resin' | 'filament' | null
  printer_id: string | null
  /** The member who asked for the print, or a null ID and the contact's name when someone without an account did. */
  requester: { id: string | null; name: string }
  created_at: Timestamp
  updated_at: Timestamp
  archived_at: Timestamp | null
}

export type WebhookEventData =
  | { type: 'request.created' | 'request.updated' | 'request.archived'; data: { request: WebhookRequest } }
  | { type: 'request.deleted'; data: { request: Pick<WebhookRequest, 'id' | 'number' | 'tag' | 'name'> } }
  | { type: 'copies.moved'; data: { request: WebhookRequest; from: Stage; to: Stage; count: number } }
  | { type: 'copies.ready'; data: { request: WebhookRequest; from: Stage; count: number } }
  | {
      type: 'plate.finished' | 'plate.failed'
      data: {
        plate: { id: string; number: number; printer_id: string | null }
        from: Stage
        to: Stage
        copies: { request_id: string; count: number }[]
      }
    }

/** What a delivery's body says: the event's ID, which receivers dedupe on, its type, when it happened, and its data. */
export type WebhookEventBody = {
  id: string
  type: WebhookSentType
  created_at: Timestamp
  data: WebhookEventData['data'] | WebhookTestData
}

/** The test event's data: the endpoint it was sent to, so a receiver shared by several can tell which one was tested. */
export type WebhookTestData = { endpoint_id: string }

export function webhookTestData(endpointId: string): WebhookTestData {
  return { endpoint_id: endpointId }
}

/** One delivery as the delivery log shows it: its latest attempt and, while pending, when the next one is due. */
export type WebhookDeliveryLogEntry = {
  id: string
  type: WebhookSentType
  status: 'pending' | 'succeeded' | 'failed'
  /** The attempts since it was made or last resent. */
  attempts: number
  responseStatus?: number
  durationMs?: number
  error?: string
  /** When it was made or last resent. */
  createdAt: number
  nextAttemptAt?: number
}
/**
 * When the delivery log says a delivery's next attempt is: only while its endpoint is on, since an endpoint that is off
 * sends nothing, and only while that time is still ahead, since a due attempt is about to be made.
 */
export function webhookNextAttemptAt(delivery: Pick<WebhookDeliveryLogEntry, 'nextAttemptAt'>, endpointEnabled: boolean, now: number) {
  return endpointEnabled && delivery.nextAttemptAt !== undefined && delivery.nextAttemptAt > now ? delivery.nextAttemptAt : undefined
}
/** How many deliveries the log shows per endpoint, newest first. */
export const WEBHOOK_DELIVERY_LOG_LIMIT = 100

export function webhookEventBody(event: { id: string; type: WebhookSentType; createdAt: number; data: unknown }): string {
  return JSON.stringify({ id: event.id, type: event.type, created_at: timestamp(event.createdAt), data: event.data })
}

function timestamp(at: number) {
  return new Date(at).toISOString()
}

function stage(id: StatusId): Stage {
  return { id, name: statusById(id).label }
}

export function webhookRequest(request: PrintRequest): WebhookRequest {
  return {
    id: request.id,
    number: request.number,
    tag: requestTag(request.number),
    name: request.name,
    quantity: request.quantity,
    stages: Object.fromEntries(workflow.statuses.map(({ id }) => [id, request.counts[id] ?? 0])),
    notes: request.notes ?? null,
    source_url: request.sourceUrl ?? null,
    print_type: request.requestedPrintType ?? null,
    printer_id: request.printerId ?? null,
    requester: { id: request.ownerUserId, name: request.ownerName },
    created_at: timestamp(request.createdAt),
    updated_at: timestamp(request.updatedAt),
    archived_at: request.archivedAt === undefined ? null : timestamp(request.archivedAt),
  }
}

export function requestEvent(type: 'request.created' | 'request.updated' | 'request.archived', request: PrintRequest): WebhookEventData {
  return { type, data: { request: webhookRequest(request) } }
}

export function requestDeletedEvent(request: Pick<PrintRequest, 'id' | 'number' | 'name'>): WebhookEventData {
  return {
    type: 'request.deleted',
    data: { request: { id: request.id, number: request.number, tag: requestTag(request.number), name: request.name } },
  }
}

/** A copy move's events, `request` as it stands after the move: `copies.moved`, and `copies.ready` when the copies reached the last stage. */
export function copyMoveEvents(request: PrintRequest, move: { from: StatusId; to: StatusId; count: number }): WebhookEventData[] {
  const payload = webhookRequest(request)
  const moved: WebhookEventData = {
    type: 'copies.moved',
    data: { request: payload, from: stage(move.from), to: stage(move.to), count: move.count },
  }
  if (!isReadyStatus(move.to)) return [moved]
  return [moved, { type: 'copies.ready', data: { request: payload, from: stage(move.from), count: move.count } }]
}

const PRINTING: StatusId = 'in_progress'
const stageIndex = (id: StatusId) => workflow.statuses.findIndex((status) => status.id === id)

/**
 * A plate run's event when its copies move from `from` to `to`: leaving Printing forward finishes the plate, and going
 * back before Printing, as a failed or cancelled print sends them, fails it. Other moves are neither.
 */
export function plateMoveEvent(
  plate: { id: string; number: number; printerId?: string },
  from: StatusId,
  to: StatusId,
  copies: { requestId: string; count: number }[],
): WebhookEventData | undefined {
  const type =
    from === PRINTING && stageIndex(to) > stageIndex(PRINTING)
      ? 'plate.finished'
      : stageIndex(to) < stageIndex(PRINTING) && stageIndex(from) >= stageIndex(PRINTING)
        ? 'plate.failed'
        : undefined
  if (!type || copies.length === 0) return undefined
  return {
    type,
    data: {
      plate: { id: plate.id, number: plate.number, printer_id: plate.printerId ?? null },
      from: stage(from),
      to: stage(to),
      copies: copies.map(({ requestId, count }) => ({ request_id: requestId, count })),
    },
  }
}
