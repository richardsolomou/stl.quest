import { sql } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { DataMigration } from './types'

// Every column is named explicitly: drizzle caches key-derived names per table name, so a key-named column here would
// hide the live schema's other columns for the rest of the process.
const estimateJobs = sqliteTable('estimate_jobs', {
  workspaceId: text('workspace_id').notNull(),
  requestId: text('request_id').notNull(),
  modelRevision: integer('model_revision').notNull(),
})

/**
 * Stamps each estimate job written before jobs recorded a model revision with its request's current revision. Those
 * releases deleted a request's jobs whenever its model was replaced, and a request that had only a link had none, so a
 * job left describes the request's current model, or is already stale by its model path. New jobs an older release
 * writes after this keep the column's default of -1, which no revision matches.
 */
export const estimateModelRevisionsMigration: DataMigration = {
  id: '0010_estimate_model_revisions',
  after: 'model_revision_stamps',
  async run(database) {
    await database
      .update(estimateJobs)
      .set({
        modelRevision: sql`(SELECT requests.model_revision FROM requests WHERE requests.workspace_id = estimate_jobs.workspace_id AND requests.id = estimate_jobs.request_id)`,
      })
      .run()
  },
}
