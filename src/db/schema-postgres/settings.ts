import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, primaryKey, pgTable, text } from 'drizzle-orm/pg-core'
import { member, organization } from './auth'

export const settings = pgTable(
  'settings',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    valueJson: text('value_json').notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.key] })],
)

export const deploymentSettings = pgTable('deployment_settings', {
  key: text().primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
})

export const assetMigrations = pgTable(
  'asset_migrations',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    appliedAt: bigint('applied_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

export const invites = pgTable(
  'invites',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    role: text({ enum: ['admin', 'requester'] }).notNull(),
    label: text(),
    recipientEmail: text('recipient_email'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    usedAt: bigint('used_at', { mode: 'number' }),
    usedBy: text('used_by'),
  },
  (table) => [check('invites_role_check', sql`${table.role} IN ('admin', 'requester')`)],
)

/** Data migrations (src/db/dataMigrations) the deployment has applied; they rewrite every workspace at once. */
export const dataMigrations = pgTable('data_migrations', {
  id: text().primaryKey(),
  appliedAt: bigint('applied_at', { mode: 'number' }).notNull(),
})

/**
 * A workspace's API tokens. Only the hash of each secret is kept. A token acts as the member who created it, so it goes
 * when that member leaves the workspace.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    name: text().notNull(),
    scope: text({ enum: ['read', 'write', 'estimate'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdBy: text('created_by').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    lastUsedAt: bigint('last_used_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [member.organizationId, member.userId],
      name: 'api_tokens_workspace_member_fk',
    }).onDelete('cascade'),
  ],
)
