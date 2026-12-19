import { bigint, foreignKey, index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'
import { organization } from './auth'

/**
 * Where a workspace posts its webhook events. `events_json` lists the event types it wants; the signing secret is stored
 * encrypted. `failing_since` is the first failed attempt since the last success, and `switched_off_at` marks an endpoint
 * STL Quest turned off after failing for too long, as opposed to one an admin turned off.
 */
export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    url: text().notNull(),
    eventsJson: text('events_json').notNull(),
    enabled: integer().notNull().default(1),
    secretEncrypted: text('secret_encrypted').notNull(),
    failingSince: bigint('failing_since', { mode: 'number' }),
    switchedOffAt: bigint('switched_off_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

/** Each webhook event, written in the same transaction as the change it describes, with the payload every delivery sends. */
export const webhookOutbox = pgTable(
  'webhook_outbox',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    type: text().notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

/** One event's delivery to one endpoint: pending until it succeeds or runs out of attempts, then kept as the delivery log. */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    endpointId: text('endpoint_id').notNull(),
    eventId: text('event_id').notNull(),
    status: text({ enum: ['pending', 'succeeded', 'failed'] }).notNull(),
    attempts: integer().notNull().default(0),
    /** The attempts made before its latest resend, so its counter never goes back and a resend still gets a full run. */
    attemptBase: integer('attempt_base').notNull().default(0),
    nextAttemptAt: bigint('next_attempt_at', { mode: 'number' }),
    lastAttemptAt: bigint('last_attempt_at', { mode: 'number' }),
    responseStatus: integer('response_status'),
    durationMs: integer('duration_ms'),
    error: text(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    completedAt: bigint('completed_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    index('webhook_deliveries_due').on(table.status, table.nextAttemptAt),
    index('webhook_deliveries_endpoint').on(table.workspaceId, table.endpointId, table.createdAt),
    index('webhook_deliveries_event').on(table.workspaceId, table.eventId),
    foreignKey({
      columns: [table.workspaceId, table.endpointId],
      foreignColumns: [webhookEndpoints.workspaceId, webhookEndpoints.id],
      name: 'webhook_deliveries_workspace_endpoint_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.workspaceId, table.eventId],
      foreignColumns: [webhookOutbox.workspaceId, webhookOutbox.id],
      name: 'webhook_deliveries_workspace_event_fk',
    }).onDelete('cascade'),
  ],
)
