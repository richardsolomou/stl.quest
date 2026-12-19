import crypto from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { DataMigration } from './types'

// Every column is named explicitly: drizzle caches key-derived names per table name, so a key-named column here would
// hide the live schema's other `requests` columns for the rest of the process.
const requests = sqliteTable('requests', {
  id: text('id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  trackingToken: text('tracking_token'),
})

/** Gives each request made before tracking links existed a token of its own, as every new request gets one. */
export const requestTrackingTokensMigration: DataMigration = {
  id: '0006_request_tracking_tokens',
  after: 'request_tracking',
  async run(database) {
    const rows = await database
      .select({ id: requests.id, workspaceId: requests.workspaceId })
      .from(requests)
      .where(isNull(requests.trackingToken))
      .all()
    for (const row of rows) {
      await database
        .update(requests)
        .set({ trackingToken: crypto.randomBytes(32).toString('base64url') })
        .where(and(eq(requests.workspaceId, row.workspaceId), eq(requests.id, row.id)))
        .run()
    }
  },
}
