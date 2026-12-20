import { sql } from 'drizzle-orm'
import { bigint, check, doublePrecision, foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core'
import { organization } from './auth'

/**
 * What a workspace owns. IDs are chosen by the browser, so they are unique only within a workspace; `position` keeps
 * the order items were added in, which picks a quote's default material, and `archived_at` takes an item out of use
 * while the prints and usage that reference it keep resolving it. Only an archived item is deleted, and deleting it
 * unlinks those references first (see `Repository.deleteInventoryItem`).
 */
export const printers = pgTable(
  'printers',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    position: integer().notNull(),
    name: text().notNull(),
    printType: text('print_type', { enum: ['resin', 'filament'] }).notNull(),
    presetId: text('preset_id'),
    widthMm: doublePrecision('width_mm'),
    depthMm: doublePrecision('depth_mm'),
    heightMm: doublePrecision('height_mm'),
    purchasePrice: doublePrecision('purchase_price'),
    lifespanHours: doublePrecision('lifespan_hours'),
    purchasedOn: text('purchased_on'),
    powerWatts: doublePrecision('power_watts'),
    pinnedGramsPerHour: doublePrecision('pinned_grams_per_hour'),
    addOnPresetIdsJson: text('add_on_preset_ids_json').notNull().default('[]'),
    slicer: text('slicer'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    check('printers_print_type_check', sql`${table.printType} IN ('resin', 'filament')`),
    index('printers_position').on(table.workspaceId, table.position),
  ],
)

export const equipment = pgTable(
  'equipment',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    position: integer().notNull(),
    name: text().notNull(),
    presetId: text('preset_id'),
    kind: text({ enum: ['wash', 'cure', 'wash-cure', 'oven', 'ultrasonic', 'dryer', 'other'] }).notNull(),
    stage: text({ enum: ['before-printing', 'finishing'] }).notNull(),
    printType: text('print_type', { enum: ['resin', 'filament'] }),
    powerWatts: doublePrecision('power_watts').notNull(),
    minutesPerUse: doublePrecision('minutes_per_use').notNull(),
    suppliesJson: text('supplies_json').notNull().default('[]'),
    purchasePrice: doublePrecision('purchase_price'),
    lifespanHours: doublePrecision('lifespan_hours'),
    purchasedOn: text('purchased_on'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    check('equipment_kind_check', sql`${table.kind} IN ('wash', 'cure', 'wash-cure', 'oven', 'ultrasonic', 'dryer', 'other')`),
    check('equipment_stage_check', sql`${table.stage} IN ('before-printing', 'finishing')`),
    check('equipment_print_type_check', sql`${table.printType} IN ('resin', 'filament') OR ${table.printType} IS NULL`),
    index('equipment_position').on(table.workspaceId, table.position),
  ],
)

/** Where consumables are bought, with what an order costs to ship and the order total that ships free. */
export const stores = pgTable(
  'stores',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    position: integer().notNull(),
    name: text().notNull(),
    shippingCost: doublePrecision('shipping_cost'),
    freeShippingOver: doublePrecision('free_shipping_over'),
    currency: text(),
    exchangeRate: doublePrecision('exchange_rate'),
    exchangeRateCurrency: text('exchange_rate_currency'),
    usualOrder: doublePrecision('usual_order'),
    url: text(),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] }), index('stores_position').on(table.workspaceId, table.position)],
)

/**
 * Slicer profiles an operator approved for estimates, each a JSON object as the engine exported it. `printer_id` binds a
 * preset to one printer; with none it estimates for any filament printer without a preset of its own. `digest` is the
 * SHA-256 of the engine and canonical profiles, which an estimate keeps so a profile change makes it stale.
 */
export const quotingPresets = pgTable(
  'quoting_presets',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    position: integer().notNull(),
    name: text().notNull(),
    printerId: text('printer_id'),
    engine: text({ enum: ['orcaslicer'] }).notNull(),
    machineProfile: text('machine_profile').notNull(),
    processProfile: text('process_profile').notNull(),
    filamentProfile: text('filament_profile').notNull(),
    digest: text().notNull(),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    check('quoting_presets_engine_check', sql`${table.engine} IN ('orcaslicer')`),
    index('quoting_presets_position').on(table.workspaceId, table.position),
    foreignKey({
      columns: [table.workspaceId, table.printerId],
      foreignColumns: [printers.workspaceId, printers.id],
      name: 'quoting_presets_workspace_printer_fk',
    }),
  ],
)

/**
 * Resins, filaments, wear parts, and supplies in one table: `price` is per litre, per kilogram, or per unit as the kind
 * is bought, `preset_id` is the resin, filament, part, or supply catalogue entry, and the remaining columns belong to one kind.
 * A part's `printer_id` is the custom printer it belongs to; it has no foreign key, since a part may name a printer that
 * no longer exists, which the library shows as a group of its own.
 */
export const consumables = pgTable(
  'consumables',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    position: integer().notNull(),
    kind: text({ enum: ['resin', 'filament', 'part', 'supply'] }).notNull(),
    name: text().notNull(),
    presetId: text('preset_id'),
    price: doublePrecision().notNull(),
    densityGramsPerMl: doublePrecision('density_grams_per_ml'),
    colourJson: text('colour_json'),
    printType: text('print_type', { enum: ['resin', 'filament'] }),
    lifespan: doublePrecision(),
    lifespanUnit: text('lifespan_unit', { enum: ['plates', 'hours'] }),
    printerPresetId: text('printer_preset_id'),
    printerId: text('printer_id'),
    unit: text({ enum: ['ml', 'g', 'item'] }),
    /** A resin or filament's own slicer, used instead of its printer's. */
    slicer: text('slicer'),
    minimumStock: doublePrecision('minimum_stock'),
    packSize: doublePrecision('pack_size'),
    storeId: text('store_id'),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    check('consumables_kind_check', sql`${table.kind} IN ('resin', 'filament', 'part', 'supply')`),
    check('consumables_print_type_check', sql`${table.printType} IN ('resin', 'filament') OR ${table.printType} IS NULL`),
    check('consumables_lifespan_unit_check', sql`${table.lifespanUnit} IN ('plates', 'hours') OR ${table.lifespanUnit} IS NULL`),
    check('consumables_unit_check', sql`${table.unit} IN ('ml', 'g', 'item') OR ${table.unit} IS NULL`),
    index('consumables_position').on(table.workspaceId, table.position),
    foreignKey({
      columns: [table.workspaceId, table.storeId],
      foreignColumns: [stores.workspaceId, stores.id],
      name: 'consumables_workspace_store_fk',
    }),
  ],
)

/** A workspace's Spoolman connection: the hash of the write-only token its bridge or other tools send spools with. */
export const spoolmanConnections = pgTable('spoolman_connections', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  receivedAt: bigint('received_at', { mode: 'number' }),
})

/** The spools Spoolman last sent, each with its filament as Spoolman describes it; they go when the connection does. */
export const spoolmanSpools = pgTable(
  'spoolman_spools',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => spoolmanConnections.workspaceId, { onDelete: 'cascade' }),
    id: integer().notNull(),
    filamentId: integer('filament_id').notNull(),
    filamentName: text('filament_name'),
    vendor: text(),
    material: text(),
    colourHex: text('colour_hex'),
    externalId: text('external_id'),
    remainingGrams: doublePrecision('remaining_grams'),
    archived: integer().notNull().default(0),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.id] })],
)

/**
 * Spools waiting for the Spoolman bridge to add them to Spoolman, and what became of them; they go when the connection
 * does, since only its bridge could add them.
 */
export const spoolmanRestocks = pgTable(
  'spoolman_restocks',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => spoolmanConnections.workspaceId, { onDelete: 'cascade' }),
    id: text().notNull(),
    filamentId: integer('filament_id').notNull(),
    filamentName: text('filament_name'),
    grams: doublePrecision(),
    status: text({ enum: ['queued', 'created', 'failed'] }).notNull(),
    spoolId: integer('spool_id'),
    error: text(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    index('spoolman_restocks_status').on(table.workspaceId, table.status, table.createdAt),
    check('spoolman_restocks_status_check', sql`${table.status} IN ('queued', 'created', 'failed')`),
  ],
)

/**
 * Orders read from forwarded confirmation emails, waiting for someone to confirm or discard them. Only the parsed lines
 * are kept, never the email or its sender; whatever feeds them must keep text that is not a product out of the lines.
 * A confirmed or discarded order is resolved: its lines are cleared, but the row stays until its 30 days are up so the
 * message ID still receives each email only once.
 */
export const pendingOrders = pgTable(
  'pending_orders',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    id: text().notNull(),
    messageId: text('message_id').notNull(),
    vendor: text().notNull(),
    currency: text(),
    linesJson: text('lines_json').notNull(),
    receivedAt: bigint('received_at', { mode: 'number' }).notNull(),
    resolvedAt: bigint('resolved_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    uniqueIndex('pending_orders_message').on(table.workspaceId, table.messageId),
    index('pending_orders_received').on(table.workspaceId, table.receivedAt),
  ],
)

/**
 * Which library filament a Spoolman filament is, when someone chose it rather than leaving it to matching; no
 * consumable means it is deliberately linked to none. Links outlive the connection, so reconnecting keeps them.
 */
export const spoolmanLinks = pgTable(
  'spoolman_links',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    filamentId: integer('filament_id').notNull(),
    consumableId: text('consumable_id'),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.filamentId] }),
    foreignKey({
      columns: [table.workspaceId, table.consumableId],
      foreignColumns: [consumables.workspaceId, consumables.id],
      name: 'spoolman_links_workspace_consumable_fk',
    }).onDelete('cascade'),
  ],
)
