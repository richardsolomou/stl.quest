import crypto from 'node:crypto'
import type { EmailDelivery } from '../adapters/email'
import { assertPublicEndpoint } from '../adapters/outbound'
import type { Telemetry } from '../core/types'
import {
  parseWebhookUrl,
  webhookAttemptOutcome,
  webhookEventBody,
  webhookEventSelection,
  webhookRetryAt,
  webhookStatusClass,
  WEBHOOK_DELIVERY_RETENTION_MS,
  WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_ENDPOINTS,
  type WebhookEndpoint,
} from '../core/webhooks'
import type { DrizzleRepository } from '../db/repository'
import type { DueWebhookDelivery } from '../db/repository/webhooks'
import { decryptSetting, encryptSetting, type EncryptedSetting } from './integrations'
import { readEmailBranding, sendWebhookSwitchedOffEmails, workspaceMailer } from './notifications'
import { serverMessages } from './locale'
import { withTelemetryContext } from './optionalTelemetry'
import type { WebhookSend } from './webhookSender'

export const WEBHOOK_SIGNATURE_HEADER = 'STLQuest-Signature'
/** How often the delivery sweep looks for due deliveries. */
export const WEBHOOK_SWEEP_INTERVAL_MS = 5_000
/** How often deliveries past the retention period are deleted. */
export const WEBHOOK_PRUNE_INTERVAL_MS = 60 * 60_000
/** How long a claimed attempt holds its delivery: longer than any attempt runs, so only a sender that died loses it. */
const WEBHOOK_CLAIM_MS = WEBHOOK_TIMEOUT_MS * 6
const WEBHOOK_SWEEP_BATCH = 50
const WEBHOOK_SWEEP_CONCURRENCY = 8

type WorkspaceWebhooks = Pick<
  DrizzleRepository,
  | 'listWebhookEndpoints'
  | 'createWebhookEndpoint'
  | 'updateWebhookEndpoint'
  | 'deleteWebhookEndpoint'
  | 'dueWebhookDeliveries'
  | 'claimWebhookDelivery'
  | 'recordWebhookAttempt'
  | 'pruneWebhookDeliveries'
>
type RootWebhooks = {
  workspacesWithDueWebhookDeliveries(now: number): Promise<string[]>
  scoped(workspaceId: string): Promise<WorkspaceWebhooks>
}

/** Why an endpoint was refused; the settings form words each one in the reader's language. */
export class WebhookEndpointError extends Error {
  status = 400
  constructor(readonly reason: 'invalid_url' | 'private_address' | 'no_events' | 'too_many') {
    super(`webhook endpoint refused: ${reason}`)
  }
}

/**
 * The `STLQuest-Signature` header value: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" keyed by the secret>`.
 * Receivers recompute it over the raw body and compare in constant time.
 */
export function webhookSignature(secret: string, timestamp: number, body: string) {
  return `t=${timestamp},v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
}

export function webhookHeaders(secret: string, event: { id: string; type: string }, body: string, now: number) {
  return {
    'content-type': 'application/json',
    'user-agent': 'STLQuest-Webhooks/1',
    'stlquest-event-id': event.id,
    'stlquest-event-type': event.type,
    [WEBHOOK_SIGNATURE_HEADER.toLowerCase()]: webhookSignature(secret, Math.floor(now / 1000), body),
  }
}

/**
 * The URL to store for an endpoint, or a 400: http or https without credentials and, when `publicOnly` as on the
 * hosted service, not a private or loopback address. Names are checked again whenever a delivery connects.
 */
export function webhookEndpointUrl(value: string, publicOnly: boolean) {
  const url = parseWebhookUrl(value)
  if (!url) throw new WebhookEndpointError('invalid_url')
  if (publicOnly) {
    try {
      assertPublicEndpoint(url.toString())
    } catch {
      throw new WebhookEndpointError('private_address')
    }
  }
  return url.toString()
}

function webhookEvents(values: unknown) {
  const events = webhookEventSelection(values)
  if (!events) throw new WebhookEndpointError('no_events')
  return events
}

/**
 * A new endpoint ready to store: its checked URL and events, and a signing secret, which is shown this once and stored
 * only encrypted. Throws a `WebhookEndpointError` for a URL or events it refuses.
 */
export function webhookEndpointInput(input: { url: string; events: unknown }, options: { publicOnly: boolean }) {
  const url = webhookEndpointUrl(input.url, options.publicOnly)
  const events = webhookEvents(input.events)
  const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`
  return { endpoint: { id: crypto.randomUUID(), url, events, secretEncrypted: JSON.stringify(encryptSetting(secret)) }, secret }
}

/** The 400 the settings form shows for a refused endpoint, in the request's language. */
export function webhookEndpointResponse(error: WebhookEndpointError) {
  const text = serverMessages().server.webhooks
  const message = {
    invalid_url: text.invalidUrl,
    private_address: text.privateAddress,
    no_events: text.noEvents,
    too_many: text.tooMany(MAX_WEBHOOK_ENDPOINTS),
  }[error.reason]
  return new Response(message, { status: error.reason === 'too_many' ? 409 : 400 })
}

/** Adds an endpoint and returns it with its signing secret. */
export async function createWebhookEndpoint(
  repository: Pick<WorkspaceWebhooks, 'listWebhookEndpoints' | 'createWebhookEndpoint'>,
  input: { url: string; events: unknown },
  options: { publicOnly: boolean; now?: number },
): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
  const { endpoint: prepared, secret } = webhookEndpointInput(input, options)
  if (!(await repository.createWebhookEndpoint(prepared, options.now ?? Date.now()))) throw new WebhookEndpointError('too_many')
  const endpoint = (await repository.listWebhookEndpoints()).find((candidate) => candidate.id === prepared.id)!
  return { endpoint, secret }
}

export type WebhookDeliveryOptions = {
  send: WebhookSend
  now?: () => number
  telemetry?: Telemetry
  /** Called once when an endpoint is switched off for failing every attempt for three days. */
  onSwitchedOff?: (workspaceId: string, endpointId: string) => Promise<void> | void
  onError?: (error: unknown, workspaceId: string) => void
}

/**
 * Attempts every due delivery once. Each workspace's due deliveries are read through its scoped repository, then all of
 * them share one pool of senders, taken in turn from each workspace, so a receiver that times out holds up only its
 * own share. Each attempt is claimed before it is sent, so two sweeps never send the same attempt, and a sweep that
 * dies mid-attempt leaves the delivery due again once its claim lapses: delivery is at least once, and receivers dedupe
 * on the event ID.
 */
export async function deliverDueWebhooks(root: RootWebhooks, options: WebhookDeliveryOptions) {
  const now = options.now ?? Date.now
  type Batch = { workspaceId: string; repository: WorkspaceWebhooks; telemetry?: Telemetry; due: DueWebhookDelivery[] }
  const batches: Batch[] = []
  for (const workspaceId of await root.workspacesWithDueWebhookDeliveries(now())) {
    try {
      const repository = await root.scoped(workspaceId)
      const due = await repository.dueWebhookDeliveries(now(), WEBHOOK_SWEEP_BATCH)
      const telemetry = options.telemetry && withTelemetryContext(options.telemetry, { workspace_id: workspaceId })
      batches.push({ workspaceId, repository, telemetry, due })
    } catch (error) {
      options.onError?.(error, workspaceId)
    }
  }
  const queue: (Batch & { delivery: DueWebhookDelivery })[] = []
  for (let index = 0; batches.some(({ due }) => index < due.length); index++) {
    for (const batch of batches) if (index < batch.due.length) queue.push({ ...batch, delivery: batch.due[index] })
  }
  let attempted = 0
  await Promise.all(
    Array.from({ length: Math.min(WEBHOOK_SWEEP_CONCURRENCY, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          if (await attemptDelivery(next.repository, next.delivery, { ...options, now, telemetry: next.telemetry }, next.workspaceId))
            attempted++
        } catch (error) {
          options.onError?.(error, next.workspaceId)
        }
      }
    }),
  )
  return attempted
}

async function attemptDelivery(
  repository: WorkspaceWebhooks,
  delivery: DueWebhookDelivery,
  options: WebhookDeliveryOptions & { now: () => number },
  workspaceId: string,
) {
  const claimedAt = options.now()
  const destination = await repository.claimWebhookDelivery(delivery.id, delivery.attempts, claimedAt, claimedAt + WEBHOOK_CLAIM_MS)
  if (!destination) return false
  const attempt = delivery.attempts + 1
  let secret: string
  try {
    secret = decryptSetting<string>(JSON.parse(destination.secretEncrypted) as EncryptedSetting)
  } catch {
    // A secret that no longer decrypts cannot sign anything, so the delivery fails without being sent.
    const { switchedOff } = await repository.recordWebhookAttempt(
      delivery.id,
      attempt,
      { outcome: 'failed', durationMs: 0, error: 'signing' },
      options.now(),
    )
    if (switchedOff) await options.onSwitchedOff?.(workspaceId, delivery.endpointId)
    return true
  }
  const body = webhookEventBody(delivery.event)
  const result = await options.send(destination.url, body, webhookHeaders(secret, delivery.event, body, options.now()))
  const finishedAt = options.now()
  const outcome = webhookAttemptOutcome(result, attempt)
  const { switchedOff } = await repository.recordWebhookAttempt(
    delivery.id,
    attempt,
    {
      outcome,
      ...(outcome === 'retry' && { retryAt: webhookRetryAt(attempt, finishedAt) }),
      ...(result.kind === 'response' ? { responseStatus: result.status } : { error: result.kind }),
      durationMs: result.durationMs,
    },
    finishedAt,
  )
  if (outcome !== 'retry') options.telemetry?.capture('server', 'webhook_delivery_completed', { status_class: webhookStatusClass(result) })
  if (switchedOff) await options.onSwitchedOff?.(workspaceId, delivery.endpointId)
  return true
}

/** Deletes every workspace's deliveries older than the delivery log keeps, and events left without any. */
export async function pruneWebhookDeliveries(
  root: {
    listWorkspaces(): Promise<{ id: string }[]>
    scoped(workspaceId: string): Promise<Pick<WorkspaceWebhooks, 'pruneWebhookDeliveries'>>
  },
  now: number,
) {
  let pruned = 0
  for (const { id } of await root.listWorkspaces()) {
    pruned += await (await root.scoped(id)).pruneWebhookDeliveries(now - WEBHOOK_DELIVERY_RETENTION_MS)
  }
  return pruned
}

/**
 * Emails the workspace's owners and admins that STL Quest switched one of its endpoints off, through the workspace's
 * mail server or the deployment's. Sends nothing when neither is set up or the endpoint has gone since.
 */
export async function emailWebhookSwitchedOff(input: {
  repository: {
    workspaceById(id: string): Promise<{ name: string } | undefined>
    scoped(workspaceId: string): Promise<Pick<DrizzleRepository, 'listUsers' | 'listWebhookEndpoints' | 'getSetting' | 'userLocale'>>
  }
  workspaceId: string
  endpointId: string
  email: EmailDelivery | undefined
  hosted: boolean
  appUrl: string | undefined
  onError: (error: unknown) => void
}) {
  const workspace = await input.repository.workspaceById(input.workspaceId)
  const repository = await input.repository.scoped(input.workspaceId)
  const endpoint = (await repository.listWebhookEndpoints()).find(({ id }) => id === input.endpointId)
  if (!workspace || !endpoint) return 0
  const admins = (await repository.listUsers()).filter((user) => user.workspaceRole === 'owner' || user.workspaceRole === 'admin')
  return await sendWebhookSwitchedOffEmails({
    mailer: await workspaceMailer(repository, input.email, input.hosted),
    branding: await readEmailBranding(repository),
    workspaceName: workspace.name,
    admins: await Promise.all(admins.map(async (admin) => ({ email: admin.email, locale: await repository.userLocale(admin.id) }))),
    endpointUrl: endpoint.url,
    settingsUrl: input.appUrl && `${input.appUrl}/settings/webhooks`,
    onError: input.onError,
  })
}
