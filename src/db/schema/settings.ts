import { sql } from 'drizzle-orm'
import { check, foreignKey, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { member, organization } from './auth'

export const settings = sqliteTable(
  'settings',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    valueJson: text('value_json').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.key] })],
)

export const deploymentSettings = sqliteTable('deployment_settings', {
  key: text().primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const assetMigrations = sqliteTable(
  'asset_migrations',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    appliedAt: integer('applied_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

export const invites = sqliteTable(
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
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    usedBy: text('used_by'),
  },
  (table) => [check('invites_role_check', sql`${table.role} IN ('admin', 'requester')`)],
)

/** Data migrations (src/db/dataMigrations) the deployment has applied; they rewrite every workspace at once. */
export const dataMigrations = sqliteTable('data_migrations', {
  id: text().primaryKey(),
  appliedAt: integer('applied_at').notNull(),
})

/**
 * A workspace's API tokens. Only the hash of each secret is kept. A token acts as the member who created it, so it goes
 * when that member leaves the workspace.
 */
export const apiTokens = sqliteTable(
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
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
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
