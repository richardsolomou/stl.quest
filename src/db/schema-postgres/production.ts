import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { organization, user } from './auth'
import { consumables, equipment, printers } from './inventory'

/**
 * A tracking token made by PostgreSQL in the shape of `newTrackingToken()`: 32 bytes as base64url, 43 characters, hashed
 * from two random UUIDs (244 random bits), since `gen_random_bytes` needs the pgcrypto extension.
 */
const databaseTrackingToken = sql`rtrim(translate(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'base64'), '+/', '-_'), '=')`

export const requests = pgTable(
  'requests',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** Taken from the workspace's `last_request_number` when the request is made, so it makes the request's `SQ-<number>` tag. */
    number: integer('number'),
    name: text().notNull(),
    fileName: text('file_name'),
    filePath: text('file_path'),
    quantity: integer().notNull(),
    /** The member who asked for the print; null when a contact without an account did (see `contactEmail`). */
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'restrict' }),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    /** When the contact stopped stage emails about this request from an email's unsubscribe link; a new address clears it. */
    contactUnsubscribedAt: bigint('contact_unsubscribed_at', { mode: 'number' }),
    /**
     * The secret in the request's public tracking link (`trackingPath`); a new one invalidates the old link. The app writes
     * `newTrackingToken()`; the default only serves replicas still on an earlier release during a rolling update.
     */
    trackingToken: text('tracking_token').notNull().default(databaseTrackingToken),
    notes: text(),
    sourceUrl: text('source_url'),
    sourceImageUrl: text('source_image_url'),
    sourceImagePath: text('source_image_path'),
    thumbnailPath: text('thumbnail_path'),
    previewPath: text('preview_path'),
    meshPath: text('mesh_path'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    assetsGeneratedAt: bigint('assets_generated_at', { mode: 'number' }),
    printerId: text('printer_id'),
    printType: text('print_type', { enum: ['resin', 'filament'] }),
    automaticPrinterAssignment: integer('automatic_printer_assignment').notNull().default(0),
    modelWidthMm: real('model_width_mm'),
    modelDepthMm: real('model_depth_mm'),
    modelHeightMm: real('model_height_mm'),
    modelVolumeMm3: real('model_volume_mm3'),
    modelSurfaceAreaMm2: real('model_surface_area_mm2'),
    /**
     * Rises with each model the request gets, uploaded or copied, first or replacing, so a plate item or estimate can tell
     * whether it describes the one it has now. Only the `requests_model_revision` trigger changes it: it raises it when
     * an attach or a model copy writes `file_name`, whichever release makes it, and undoes any other write of it.
     */
    modelRevision: integer('model_revision').notNull().default(0),
    estimatedMaterialOverride: real('estimated_material_override'),
    estimatedPrintMinutesOverride: real('estimated_print_minutes_override'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    unarchivedAt: bigint('unarchived_at', { mode: 'number' }),
    chargedAmount: doublePrecision('charged_amount'),
    chargedCurrency: text('charged_currency'),
    /** The resin or filament the print is made in; null means the first active material of its print type. */
    materialId: text('material_id'),
    /** How the request came in from outside the workspace: `public_form` for its public request form; null for a member's. */
    intake: text('intake', { enum: ['public_form'] }),
    /** The estimate the public form showed the requester, as `StoredQuote` JSON; null when it showed none. */
    quoteJson: text('quote_json'),
    /** A hash of the secret in the confirmation link a public request's contact was emailed; cleared once they confirm. */
    confirmationTokenHash: text('confirmation_token_hash'),
    /** When the contact confirmed their email with this request's own link; a past confirmation never counts for a new request. */
    contactConfirmedAt: bigint('contact_confirmed_at', { mode: 'number' }),
  },
  (table) => [
    check(
      'requests_requester_check',
      sql`${table.ownerUserId} IS NOT NULL OR (${table.contactName} IS NOT NULL AND ${table.contactEmail} IS NOT NULL)`,
    ),
    check('requests_print_type_check', sql`${table.printType} IN ('resin', 'filament') OR ${table.printType} IS NULL`),
    check(
      'requests_model_source_check',
      sql`(${table.fileName} IS NOT NULL AND ${table.filePath} IS NOT NULL) OR (${table.fileName} IS NULL AND ${table.filePath} IS NULL AND trim(coalesce(${table.sourceUrl}, '')) <> '')`,
    ),
    index('requests_created').on(table.createdAt),
    index('requests_workspace_created').on(table.workspaceId, table.createdAt),
    unique('requests_workspace_id_unique').on(table.workspaceId, table.id),
    unique('requests_workspace_number_unique').on(table.workspaceId, table.number),
    index('requests_print_type').on(table.printType),
    index('requests_printer_id').on(table.printerId),
    index('requests_owner_user_id').on(table.ownerUserId),
    uniqueIndex('requests_tracking_token_unique').on(table.trackingToken),
    uniqueIndex('requests_confirmation_token_hash_unique').on(table.confirmationTokenHash),
    index('requests_workspace_contact_email').on(table.workspaceId, table.contactEmail),
    foreignKey({
      columns: [table.workspaceId, table.printerId],
      foreignColumns: [printers.workspaceId, printers.id],
      name: 'requests_workspace_printer_fk',
    }),
    index('requests_material').on(table.workspaceId, table.materialId),
    foreignKey({
      columns: [table.workspaceId, table.materialId],
      foreignColumns: [consumables.workspaceId, consumables.id],
      name: 'requests_workspace_material_fk',
    }),
  ],
)

export const requestStatuses = pgTable(
  'request_statuses',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    statusId: text('status_id').notNull(),
    quantity: integer().notNull(),
    sortOrder: real('sort_order'),
    completedAt: bigint('completed_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.requestId, table.statusId] }),
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'request_statuses_workspace_request_fk',
    }).onDelete('cascade'),
  ],
)

/** When each request last emailed its requester about each stage, so batches of moved copies send one email a window. */
export const requestStageEmails = pgTable(
  'request_stage_emails',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    stage: text().notNull(),
    sentAt: bigint('sent_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.requestId, table.stage] }),
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'request_stage_emails_workspace_request_fk',
    }).onDelete('cascade'),
  ],
)

/**
 * Every change to where a print's copies are, for the production report (see core/report): copies moved between
 * stages, added to one (`from_status` null), or deleted from one (`to_status` null). Written in the transaction that
 * changes `request_statuses`, and kept when the print is deleted.
 */
export const copyStageChanges = pgTable(
  'copy_stage_changes',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    copies: integer().notNull(),
    changedAt: bigint('changed_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('copy_stage_changes_changed').on(table.workspaceId, table.changedAt),
    index('copy_stage_changes_request').on(table.workspaceId, table.requestId),
    check('copy_stage_changes_copies_check', sql`${table.copies} > 0`),
    check('copy_stage_changes_stage_check', sql`${table.fromStatus} IS NOT NULL OR ${table.toStatus} IS NOT NULL`),
  ],
)

export const printGroups = pgTable(
  'print_groups',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    color: text({ enum: ['blue', 'green', 'amber', 'violet', 'rose', 'cyan', 'orange', 'lime', 'fuchsia', 'sky', 'teal', 'indigo'] })
      .notNull()
      .default('blue'),
    parentId: text('parent_id'),
    statusId: text('status_id').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    unique('print_groups_workspace_id_unique').on(table.workspaceId, table.id),
    index('print_groups_status').on(table.workspaceId, table.statusId),
    foreignKey({
      columns: [table.workspaceId, table.parentId],
      foreignColumns: [table.workspaceId, table.id],
      name: 'print_groups_workspace_parent_fk',
    }).onDelete('cascade'),
  ],
)

export const printGroupItems = pgTable(
  'print_group_items',
  {
    workspaceId: text('workspace_id').notNull(),
    groupId: text('group_id').notNull(),
    requestId: text('request_id').notNull(),
    statusId: text('status_id').notNull(),
    quantity: integer().notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.groupId, table.requestId, table.statusId] }),
    foreignKey({
      columns: [table.workspaceId, table.groupId],
      foreignColumns: [printGroups.workspaceId, printGroups.id],
      name: 'print_group_items_workspace_group_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'print_group_items_workspace_request_fk',
    }).onDelete('cascade'),
    check('print_group_items_quantity_check', sql`${table.quantity} > 0`),
  ],
)

export const operations = pgTable(
  'operations',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    kind: text({ enum: ['move', 'delete', 'upload', 'attach', 'repeat', 'copyModel', 'guestUpload'] }).notNull(),
    requestId: text('request_id'),
    uploadId: text('upload_id'),
    payloadJson: text('payload_json').notNull(),
    state: text({ enum: ['prepared', 'assets_moved', 'committed'] }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    check('operations_kind_check', sql`${table.kind} IN ('move', 'delete', 'upload', 'attach', 'repeat', 'copyModel', 'guestUpload')`),
    check('operations_state_check', sql`${table.state} IN ('prepared', 'assets_moved', 'committed')`),
    index('operations_state').on(table.state, table.createdAt),
    uniqueIndex('operations_active_request')
      .on(table.workspaceId, table.requestId)
      .where(sql`${table.requestId} IS NOT NULL AND ${table.state} <> 'committed'`),
    uniqueIndex('operations_upload')
      .on(table.workspaceId, table.uploadId)
      .where(sql`${table.uploadId} IS NOT NULL`),
  ],
)

export const uploadSessions = pgTable(
  'upload_sessions',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    bytes: bigint({ mode: 'number' }).notNull().default(0),
    finalizingBytes: bigint('finalizing_bytes', { mode: 'number' }).notNull().default(0),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    completedRequestId: text('completed_request_id'),
  },
  (table) => [
    index('upload_sessions_owner').on(table.workspaceId, table.ownerId, table.expiresAt),
    foreignKey({
      columns: [table.workspaceId, table.completedRequestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'upload_sessions_workspace_request_fk',
    }).onDelete('cascade'),
  ],
)

/**
 * A model a visitor uploaded to a workspace's public request form, before any request exists. It is measured once it
 * arrives; an upload that stops arriving expires within minutes, and a measured one a few hours after it was measured. A
 * submitted form attaches it to the new request.
 */
export const guestUploads = pgTable(
  'guest_uploads',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    /** A keyed hash of the visitor's address, so one visitor can hold only a few of the workspace's uploads at once. */
    client: text().notNull(),
    bytes: bigint({ mode: 'number' }).notNull(),
    /** Set once the asset worker measured the finished upload; until then the upload is still arriving. */
    widthMm: real('width_mm'),
    depthMm: real('depth_mm'),
    heightMm: real('height_mm'),
    volumeMm3: real('volume_mm3'),
    surfaceAreaMm2: real('surface_area_mm2'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('guest_uploads_workspace_expiry').on(table.workspaceId, table.expiresAt),
    index('guest_uploads_workspace_client').on(table.workspaceId, table.client, table.expiresAt),
    // What names an upload, such as its slicer estimate, does so within its workspace.
    uniqueIndex('guest_uploads_workspace_id_unique').on(table.workspaceId, table.id),
  ],
)

export const managedStorageUsage = pgTable('managed_storage_usage', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  persistedBytes: bigint('persisted_bytes', { mode: 'number' }).notNull().default(0),
  assetReservedBytes: bigint('asset_reserved_bytes', { mode: 'number' }).notNull().default(0),
})

export const managedStorageAccounts = pgTable('managed_storage_accounts', {
  ownerId: text('owner_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  persistedBytes: bigint('persisted_bytes', { mode: 'number' }).notNull().default(0),
  assetReservedBytes: bigint('asset_reserved_bytes', { mode: 'number' }).notNull().default(0),
})

export const managedStorageEntitlements = pgTable(
  'managed_storage_entitlements',
  {
    workspaceId: text('workspace_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => managedStorageAccounts.ownerId, { onDelete: 'cascade' }),
  },
  (table) => [index('managed_storage_entitlements_owner').on(table.ownerId)],
)

/**
 * The append-only usage log (see core/usage). Deleting a printer, equipment, or consumable clears its foreign key here
 * and keeps its name and kind in `deleted_item_name` and `deleted_item_kind` where it was what the event used; request
 * and user IDs are plain text, as deleting a print or an account must not erase the stock and spend it recorded.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    transactionId: text('transaction_id').notNull(),
    stage: text({ enum: ['printing', 'finishing', 'stock'] }).notNull(),
    kind: text({ enum: ['use', 'restock', 'correction', 'waste', 'replace'] }).notNull(),
    requestId: text('request_id'),
    printerId: text('printer_id'),
    equipmentId: text('equipment_id'),
    consumableId: text('consumable_id'),
    amount: doublePrecision().notNull(),
    unit: text({ enum: ['ml', 'g', 'item', 'minute', 'plate'] }).notNull(),
    copies: integer(),
    outcome: text({ enum: ['completed', 'failed'] }),
    unitPrice: doublePrecision('unit_price'),
    currency: text(),
    estimated: integer().notNull().default(0),
    userId: text('user_id'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    undoneAt: bigint('undone_at', { mode: 'number' }),
    plateId: text('plate_id'),
    supersededBy: text('superseded_by'),
    deletedItemName: text('deleted_item_name'),
    deletedItemKind: text('deleted_item_kind', { enum: ['printer', 'equipment', 'resin', 'filament', 'part', 'supply'] }),
  },
  (table) => [
    check('usage_events_stage_check', sql`${table.stage} IN ('printing', 'finishing', 'stock')`),
    check('usage_events_kind_check', sql`${table.kind} IN ('use', 'restock', 'correction', 'waste', 'replace')`),
    check('usage_events_unit_check', sql`${table.unit} IN ('ml', 'g', 'item', 'minute', 'plate')`),
    check('usage_events_outcome_check', sql`${table.outcome} IN ('completed', 'failed') OR ${table.outcome} IS NULL`),
    check('usage_events_copies_check', sql`${table.copies} > 0 OR ${table.copies} IS NULL`),
    check(
      'usage_events_deleted_item_kind_check',
      sql`${table.deletedItemKind} IN ('printer', 'equipment', 'resin', 'filament', 'part', 'supply') OR ${table.deletedItemKind} IS NULL`,
    ),
    index('usage_events_request').on(table.workspaceId, table.requestId),
    index('usage_events_consumable').on(table.workspaceId, table.consumableId),
    index('usage_events_transaction').on(table.workspaceId, table.transactionId),
    index('usage_events_created').on(table.workspaceId, table.createdAt),
    index('usage_events_superseded').on(table.workspaceId, table.supersededBy),
    index('usage_events_printer').on(table.workspaceId, table.printerId),
    foreignKey({
      columns: [table.workspaceId, table.printerId],
      foreignColumns: [printers.workspaceId, printers.id],
      name: 'usage_events_workspace_printer_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.equipmentId],
      foreignColumns: [equipment.workspaceId, equipment.id],
      name: 'usage_events_workspace_equipment_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.consumableId],
      foreignColumns: [consumables.workspaceId, consumables.id],
      name: 'usage_events_workspace_consumable_fk',
    }),
  ],
)

/**
 * What went on one run of a printer, so the slicer's totals for the run can be split across its prints (see core/plates).
 * A plate started from the board runs: `status_id` is the stage its copies move through together, null once the run is
 * over. It keeps the usage transaction it recorded so a new upload replaces it.
 */
export const plates = pgTable(
  'plates',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    printerId: text('printer_id'),
    otherStuff: integer('other_stuff').notNull().default(0),
    transactionId: text('transaction_id'),
    source: text({ enum: ['file', 'totals', 'printer'] }),
    method: text({ enum: ['measured', 'volume', 'estimate', 'even'] }),
    unit: text({ enum: ['g', 'ml'] }),
    minutes: doublePrecision(),
    otherAmount: doublePrecision('other_amount'),
    overheadAmount: doublePrecision('overhead_amount'),
    recordedAt: bigint('recorded_at', { mode: 'number' }),
    statusId: text('status_id', { enum: ['in_progress', 'post_processing'] }),
    startedAt: bigint('started_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    unique('plates_workspace_id_unique').on(table.workspaceId, table.id),
    unique('plates_workspace_number_unique').on(table.workspaceId, table.number),
    check('plates_source_check', sql`${table.source} IN ('file', 'totals', 'printer') OR ${table.source} IS NULL`),
    check('plates_status_check', sql`${table.statusId} IN ('in_progress', 'post_processing') OR ${table.statusId} IS NULL`),
    index('plates_status').on(table.workspaceId, table.statusId),
    check('plates_method_check', sql`${table.method} IN ('measured', 'volume', 'estimate', 'even') OR ${table.method} IS NULL`),
    check('plates_unit_check', sql`${table.unit} IN ('g', 'ml') OR ${table.unit} IS NULL`),
    foreignKey({
      columns: [table.workspaceId, table.printerId],
      foreignColumns: [printers.workspaceId, printers.id],
      name: 'plates_workspace_printer_fk',
    }),
  ],
)

export const plateItems = pgTable(
  'plate_items',
  {
    workspaceId: text('workspace_id').notNull(),
    plateId: text('plate_id').notNull(),
    requestId: text('request_id').notNull(),
    copies: integer().notNull(),
    amount: doublePrecision(),
    minutes: doublePrecision(),
    /** The request's model revision when the plate was built: its figures describe that model, not a later one. */
    modelRevision: integer('model_revision').notNull().default(0),
    /**
     * Whether a slicer estimate of the same revision is of the model this plate printed: true when the plate is recorded
     * under the `requests_model_revision` trigger, which raises the revision on every model change, since an estimate
     * that can pair is made under it too. A plate stored before that trigger, or by a release that does not write this
     * column, keeps false, so no slicer estimate pairs with it, while its geometry still counts.
     */
    modelRevisionVerified: integer('model_revision_verified').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.plateId, table.requestId] }),
    index('plate_items_request').on(table.workspaceId, table.requestId),
    foreignKey({
      columns: [table.workspaceId, table.plateId],
      foreignColumns: [plates.workspaceId, plates.id],
      name: 'plate_items_workspace_plate_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'plate_items_workspace_request_fk',
    }).onDelete('cascade'),
    check('plate_items_copies_check', sql`${table.copies} > 0`),
  ],
)

/**
 * Prints a printer reported running, through Bambuddy's webhook (see core/printJobs). Each links to the plate run it
 * was, or waits unlinked until someone attaches it or marks it personal; deleting a plate unlinks its prints first.
 */
export const printJobs = pgTable(
  'print_jobs',
  {
    id: text().primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    printerName: text('printer_name').notNull(),
    printerId: text('printer_id'),
    fileName: text('file_name'),
    outcome: text({ enum: ['printing', 'finished', 'failed', 'cancelled'] }).notNull(),
    minutes: doublePrecision(),
    grams: doublePrecision(),
    filamentDetails: text('filament_details'),
    /** JSON: what the print used per Spoolman spool, as `PrintSpoolUsage[]`. */
    filamentUsage: text('filament_usage'),
    /** JSON: what its sliced file from Bambuddy's archive says each object used, as `PrintSlicedPlate`. */
    slicedPlate: text('sliced_plate'),
    /** JSON: the objects skipped on it and the copies they sent back, as `PrintSkips`. */
    skips: text('skips'),
    reason: text(),
    progress: doublePrecision(),
    archiveId: text('archive_id'),
    runId: text('run_id'),
    plateId: text('plate_id'),
    personal: integer('personal').notNull().default(0),
    transactionId: text('transaction_id'),
    startedAt: bigint('started_at', { mode: 'number' }),
    endedAt: bigint('ended_at', { mode: 'number' }),
    receivedAt: bigint('received_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    unique('print_jobs_workspace_id_unique').on(table.workspaceId, table.id),
    index('print_jobs_received').on(table.workspaceId, table.receivedAt),
    index('print_jobs_plate').on(table.workspaceId, table.plateId),
    check('print_jobs_outcome_check', sql`${table.outcome} IN ('printing', 'finished', 'failed', 'cancelled')`),
    foreignKey({
      columns: [table.workspaceId, table.printerId],
      foreignColumns: [printers.workspaceId, printers.id],
      name: 'print_jobs_workspace_printer_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.plateId],
      foreignColumns: [plates.workspaceId, plates.id],
      name: 'print_jobs_workspace_plate_fk',
    }),
  ],
)

/**
 * An online store whose paid orders arrive by webhook. `id` names it in its webhook URL, so it is unique across
 * workspaces; `credentials_json` is encrypted like the other integration secrets and holds what signs its webhooks.
 */
export const storeConnections = pgTable(
  'store_connections',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    provider: text({ enum: ['shopify', 'woocommerce'] }).notNull(),
    shop: text().notNull(),
    credentialsJson: text('credentials_json').notNull(),
    webhookId: text('webhook_id'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    receivedAt: bigint('received_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    uniqueIndex('store_connections_id').on(table.id),
    // One connection per store in a workspace, so two connects racing for it cannot both keep it.
    uniqueIndex('store_connections_shop').on(table.workspaceId, table.provider, table.shop),
    check('store_connections_provider_check', sql`${table.provider} IN ('shopify', 'woocommerce')`),
  ],
)

/**
 * What a store product prints as: the request whose model its orders copy, a print type and material, or nothing
 * printed at all. Deleting the request or material unlinks it (see `Repository.deleteRequest` and `deleteInventoryItem`).
 */
export const storeProductLinks = pgTable(
  'store_product_links',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    productId: text('product_id').notNull(),
    printed: integer().notNull(),
    modelRequestId: text('model_request_id'),
    consumableId: text('consumable_id'),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.connectionId, table.productId] }),
    foreignKey({
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [storeConnections.workspaceId, storeConnections.id],
      name: 'store_product_links_workspace_connection_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.workspaceId, table.modelRequestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'store_product_links_workspace_request_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.consumableId],
      foreignColumns: [consumables.workspaceId, consumables.id],
      name: 'store_product_links_workspace_consumable_fk',
    }),
  ],
)

/**
 * Each line of a paid store order, kept so a replayed webhook records nothing twice and so the products orders name can
 * be linked to what they print as.
 */
export const storeOrderLines = pgTable(
  'store_order_lines',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    orderId: text('order_id').notNull(),
    lineId: text('line_id').notNull(),
    orderNumber: text('order_number').notNull(),
    productId: text('product_id'),
    title: text().notNull(),
    quantity: integer().notNull(),
    receivedAt: bigint('received_at', { mode: 'number' }).notNull(),
    /** The request a printed line became; a line outlives its request, so a replayed delivery still makes nothing. */
    requestId: text('request_id'),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.connectionId, table.orderId, table.lineId] }),
    index('store_order_lines_product').on(table.workspaceId, table.connectionId, table.productId),
    foreignKey({
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [storeConnections.workspaceId, storeConnections.id],
      name: 'store_order_lines_workspace_connection_fk',
    }).onDelete('cascade'),
    index('store_order_lines_request').on(table.workspaceId, table.requestId),
    foreignKey({
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [requests.workspaceId, requests.id],
      name: 'store_order_lines_workspace_request_fk',
    }),
  ],
)
