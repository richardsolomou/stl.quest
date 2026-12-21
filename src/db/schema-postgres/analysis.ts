import { sql } from 'drizzle-orm'
import { bigint, check, doublePrecision, foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core'
import { organization } from './auth'
import { quotingPresets } from './inventory'
import { requests } from './production'

export const assetGenerationJobs = pgTable(
  'asset_generation_jobs',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    stage: text({ enum: ['geometry', 'thumbnail', 'preview'] }).notNull(),
    status: text({ enum: ['pending', 'running', 'ready', 'skipped', 'failed'] }).notNull(),
    error: text(),
    failureKind: text('failure_kind', { enum: ['permanent', 'storage', 'too_large'] }),
    queuedAt: bigint('queued_at', { mode: 'number' }).notNull(),
    startedAt: bigint('started_at', { mode: 'number' }),
    finishedAt: bigint('finished_at', { mode: 'number' }),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'asset_generation_jobs_workspace_request_fk',
    }).onDelete('cascade'),
    check('asset_generation_jobs_stage_check', sql`${table.stage} IN ('geometry', 'thumbnail', 'preview')`),
    check('asset_generation_jobs_status_check', sql`${table.status} IN ('pending', 'running', 'ready', 'skipped', 'failed')`),
    primaryKey({ columns: [table.workspaceId, table.requestId, table.stage] }),
    index('asset_generation_jobs_workspace_status').on(table.workspaceId, table.status, table.queuedAt),
  ],
)

/**
 * Each request's slicer estimate: the latest claim a slicer worker made on it (`id` is new for every claim) and what
 * came of it. It is current while `preset_digest` and `model_path` match the request's preset and model; otherwise the
 * next claim takes the request again. A request's deletion takes its estimate with it, and so does its preset's.
 */
export const estimateJobs = pgTable(
  'estimate_jobs',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    requestId: text('request_id').notNull(),
    presetId: text('preset_id').notNull(),
    presetDigest: text('preset_digest').notNull(),
    modelPath: text('model_path').notNull(),
    /**
     * The request's model revision at the claim: the estimate describes that model, and is stale once the request has
     * another. A job stored before this column, or written by a release that does not set it, takes -1, which no revision
     * matches: whether it sliced the request's current model cannot be shown, so it is never current and never pairs.
     */
    modelRevision: integer('model_revision').notNull().default(-1),
    status: text({ enum: ['claimed', 'done', 'failed'] }).notNull(),
    attempts: integer().notNull(),
    claimedAt: bigint('claimed_at', { mode: 'number' }).notNull(),
    leaseExpiresAt: bigint('lease_expires_at', { mode: 'number' }).notNull(),
    seconds: doublePrecision(),
    grams: doublePrecision(),
    engineVersion: text('engine_version'),
    failureCode: text('failure_code', {
      enum: ['unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error', 'abandoned'],
    }),
    failureDetail: text('failure_detail'),
    completedAt: bigint('completed_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    uniqueIndex('estimate_jobs_workspace_request_unique').on(table.workspaceId, table.requestId),
    index('estimate_jobs_workspace_preset').on(table.workspaceId, table.presetId),
    check('estimate_jobs_status_check', sql`${table.status} IN ('claimed', 'done', 'failed')`),
    check(
      'estimate_jobs_failure_code_check',
      sql`${table.failureCode} IN ('unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error', 'abandoned') OR ${table.failureCode} IS NULL`,
    ),
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'estimate_jobs_workspace_request_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.workspaceId, table.presetId],
      foreignColumns: [quotingPresets.workspaceId, quotingPresets.id],
      name: 'estimate_jobs_workspace_preset_fk',
    }).onDelete('cascade'),
  ],
)
