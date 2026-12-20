import { foreignKey, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { organization } from './auth'

/**
 * Where a workspace posts its webhook events. `events_json` lists the event types it wants; the signing secret is stored
 * encrypted. `failing_since` is the first failed attempt since the last success, and `switched_off_at` marks an endpoint
 * STL Quest turned off after failing for too long, as opposed to one an admin turned off.
 */
export const webhookEndpoints = sqliteTable(
  'webhook_endpoints',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    url: text().notNull(),
    eventsJson: text('events_json').notNull(),
    enabled: integer({ mode: 'boolean' }).notNull().default(true),
    secretEncrypted: text('secret_encrypted').notNull(),
    failingSince: integer('failing_since'),
    switchedOffAt: integer('switched_off_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

/** Each webhook event, written in the same transaction as the change it describes, with the payload every delivery sends. */
export const webhookOutbox = sqliteTable(
  'webhook_outbox',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    type: text().notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

/** One event's delivery to one endpoint: pending until it succeeds or runs out of attempts, then kept as the delivery log. */
export const webhookDeliveries = sqliteTable(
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
    nextAttemptAt: integer('next_attempt_at'),
    lastAttemptAt: integer('last_attempt_at'),
    responseStatus: integer('response_status'),
    durationMs: integer('duration_ms'),
    error: text(),
    createdAt: integer('created_at').notNull(),
    completedAt: integer('completed_at'),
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
