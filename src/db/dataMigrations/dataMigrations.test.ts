import fs from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PostgreSQLBackend } from '../backends/postgres'
import { SQLiteBackend } from '../backends/sqlite'
import { createDatabase } from '../connection'
import { DrizzleRepository } from '../repository'
import { dataMigrations as applied, deploymentSettings, organization, settings, user } from '../schema'
import type { DatabaseBackend } from '../backend'
import type { STLQuestDatabase } from '../connection'
import type { Consumable } from '../../core/consumables'
import type { EquipmentItem } from '../../core/equipment'
import type { PrinterProfile } from '../../core/types'
import type { UsageEvent } from '../../core/usage'
import { dataMigrations, runMigrations } from '.'
import { inventoryTablesMigration } from './0002InventoryTables'
import { detachRebalancedPrintsMigration } from './0005DetachRebalancedPrints'
import { storeConnectionDuplicatesMigration } from './0007StoreConnectionDuplicates'
import { nativeSocialSignInOffMigration } from './0009NativeSocialSignInOff'
import type { DataMigration, MigrationLog } from './types'

const silent = (): MigrationLog => ({ info: vi.fn(), warn: vi.fn() })

describe('data migration registry', () => {
  let backend: SQLiteBackend

  afterEach(() => backend.close())

  async function migrated() {
    backend = new SQLiteBackend(createDatabase(':memory:'))
    await backend.initialize(silent())
    await backend.database.delete(applied).run()
    return backend.database
  }

  function migration(
    id: string,
    calls: string[],
    run: (database: Parameters<DataMigration['run']>[0]) => Promise<void> = async () => undefined,
  ) {
    return {
      id,
      after: 'inventory',
      async run(database) {
        calls.push(id)
        await run(database)
      },
    } satisfies DataMigration
  }

  function schemaSpy(calls: string[]) {
    return { migrateSchema: async (through?: string) => void calls.push(`schema:${through ?? 'all'}`) }
  }

  it('runs each pending migration after the schema migration it follows, then the rest of the schema', async () => {
    const database = await migrated()
    const calls: string[] = []

    await runMigrations(schemaSpy(calls), database, silent(), [migration('0001_first', calls), migration('0002_second', calls)])

    expect(calls).toEqual(['schema:inventory', '0001_first', 'schema:inventory', '0002_second', 'schema:all'])
  })

  it('runs each migration once', async () => {
    const database = await migrated()
    const calls: string[] = []
    const migrations = [migration('0001_first', calls), migration('0002_second', calls)]

    await runMigrations(schemaSpy([]), database, silent(), migrations)
    await runMigrations(schemaSpy([]), database, silent(), migrations)

    expect(calls).toEqual(['0001_first', '0002_second'])
  })

  it('stops at a failure and retries from it on the next start', async () => {
    const database = await migrated()
    const calls: string[] = []
    let broken = true
    const migrations = [
      migration('0001_first', calls),
      migration('0002_second', calls, async () => {
        if (broken) throw new Error('migration failed')
      }),
      migration('0003_third', calls),
    ]

    await expect(runMigrations(schemaSpy([]), database, silent(), migrations)).rejects.toThrow('migration failed')
    broken = false
    await runMigrations(schemaSpy([]), database, silent(), migrations)

    expect(calls).toEqual(['0001_first', '0002_second', '0002_second', '0003_third'])
  })

  it('rolls back what a failed migration wrote', async () => {
    const database = await migrated()
    await database.insert(organization).values({ id: 'farm', name: 'Farm', slug: 'farm', createdAt: new Date() }).run()
    const failing = migration('0001_first', [], async (tx) => {
      await tx.insert(settings).values({ workspaceId: 'farm', key: 'half-done', valueJson: 'true', updatedAt: 0 }).run()
      throw new Error('migration failed')
    })

    await expect(runMigrations(schemaSpy([]), database, silent(), [failing])).rejects.toThrow('migration failed')

    expect({
      settings: await database.select().from(settings).all(),
      applied: await database.select().from(applied).all(),
    }).toEqual({ settings: [], applied: [] })
  })

  it('refuses a registry that is out of order', async () => {
    const database = await migrated()

    await expect(
      runMigrations(schemaSpy([]), database, silent(), [migration('0002_second', []), migration('0001_first', [])]),
    ).rejects.toThrow('data migrations must be appended in order')
  })

  it('follows schema migrations that both dialects have, in the order they were generated', () => {
    for (const folder of ['drizzle', 'drizzle-postgres']) {
      const journal = JSON.parse(fs.readFileSync(path.resolve(folder, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] }
      const names = journal.entries.map(({ tag }) => tag.replace(/^\d+_/, ''))
      const positions = dataMigrations.map(({ after }) => names.indexOf(after))

      expect(positions.every((position, index) => position >= 0 && position >= (positions[index - 1] ?? 0))).toBe(true)
    }
  })
})

const backends = process.env.POSTGRES_TEST_URL ? (['sqlite', 'postgres'] as const) : (['sqlite'] as const)

const resin: PrinterProfile = { id: 'saturn', name: 'Saturn', printType: 'resin', widthMm: 200, depthMm: 120, heightMm: 200 }
const filament: PrinterProfile = { id: 'mk4', name: 'MK4', printType: 'filament', archived: true }
const wash: EquipmentItem = {
  id: 'wash',
  name: 'Wash station',
  kind: 'wash',
  stage: 'finishing',
  powerWatts: 50,
  minutesPerUse: 10,
  supplies: [{ consumableId: 'ipa', amountPerUse: 200 }],
}
const library: Consumable[] = [
  { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 30, densityGramsPerMl: 1.1, minimumStock: 500 },
  { id: 'pla', kind: 'filament', name: 'PLA', pricePerKg: 20, colour: { name: 'Black', hex: '#000000' } },
  { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 8 },
  { id: 'tank', kind: 'part', name: 'Tank', printType: 'resin', price: 40, lifespan: 1_000, lifespanUnit: 'plates', printerId: 'saturn' },
]

describe.each(backends)('upgrading stored inventory (%s)', (dialect) => {
  let backend: DatabaseBackend<STLQuestDatabase>
  let repository: DrizzleRepository

  afterEach(async () => await repository?.close())

  /** A database as the last release left it: every schema migration before the inventory tables, and a workspace. */
  async function released() {
    if (dialect === 'postgres') {
      const url = process.env.POSTGRES_TEST_URL!
      if (!new URL(url).pathname.endsWith('_test')) throw new Error('POSTGRES_TEST_URL must name a database ending in _test')
      const client = postgres(url, { max: 1, onnotice: () => undefined })
      await client`DROP SCHEMA public CASCADE`
      await client`DROP SCHEMA IF EXISTS drizzle CASCADE`
      await client`CREATE SCHEMA public`
      await client.end()
    }
    backend =
      dialect === 'postgres' ? PostgreSQLBackend.open(process.env.POSTGRES_TEST_URL!) : new SQLiteBackend(createDatabase(':memory:'))
    await backend.migrateSchema('usage_events')
    repository = await DrizzleRepository.create(backend, { initialize: false })
    const now = new Date()
    // Raw SQL: the live `organization` schema has columns this release's table does not.
    await backend.database.run(
      sql`INSERT INTO organization (id, name, slug, "createdAt") VALUES ('farm', 'Farm', 'farm', ${now.toISOString()})`,
    )
    await backend.database
      .insert(user)
      .values({
        id: 'maker',
        name: 'Maker',
        email: 'maker@example.com',
        emailVerified: true,
        role: 'requester',
        createdAt: now,
        updatedAt: now,
      })
      .run()
    return await repository.scoped('farm')
  }

  /** Written as the released schema stored it, since the repository writes columns added after it. */
  async function print(id: string, printerId?: string) {
    await backend.database.run(sql`
      INSERT INTO requests (id, workspace_id, name, file_name, file_path, quantity, owner_user_id, printer_id, created_at, updated_at)
      VALUES (${id}, 'farm', ${id}, ${`${id}.stl`}, ${`${id}.stl`}, 1, 'maker', ${printerId ?? null}, 0, 0)
    `)
  }

  /** Written as the released schema stored it, since the repository writes columns added after it. */
  async function usage(id: string, references: Pick<UsageEvent, 'printerId' | 'equipmentId' | 'consumableId'>) {
    await backend.database.run(sql`
      INSERT INTO usage_events (id, workspace_id, transaction_id, stage, kind, printer_id, equipment_id, consumable_id, amount, unit, created_at)
      VALUES (${id}, 'farm', ${id}, 'printing', 'use', ${references.printerId ?? null}, ${references.equipmentId ?? null}, ${references.consumableId ?? null}, 1, 'minute', 0)
    `)
  }

  async function upgrade(log = silent()) {
    await backend.initialize(log)
    return await repository.scoped('farm')
  }

  it('copies printers, equipment, and consumables in their stored order', async () => {
    const workspace = await released()
    await workspace.setSettings({ printers: [resin, filament], equipment: [wash], consumables: library })

    const upgraded = await upgrade()

    expect({
      printers: await upgraded.listInventory('printers'),
      equipment: await upgraded.listInventory('equipment'),
      consumables: await upgraded.listInventory('consumables'),
    }).toEqual({ printers: [resin, filament], equipment: [wash], consumables: library })
  })

  it('removes the settings it copied', async () => {
    const workspace = await released()
    await workspace.setSettings({ printers: [resin], equipment: [wash], consumables: library })

    const upgraded = await upgrade()

    expect([
      await upgraded.getSetting('printers'),
      await upgraded.getSetting('equipment'),
      await upgraded.getSetting('consumables'),
    ]).toEqual([undefined, undefined, undefined])
  })

  it('remembers printer setup that finished without a printer', async () => {
    const workspace = await released()
    await workspace.setSetting('printers', [])

    expect(await (await upgrade()).getSetting('printers-skipped')).toBe(true)
  })

  it('clears references to items that were no longer stored, and logs them', async () => {
    const workspace = await released()
    await workspace.setSettings({ printers: [resin], equipment: [wash], consumables: library })
    await print('kept', 'saturn')
    await print('orphaned', 'removed-printer')
    await usage('printing', { printerId: 'removed-printer', consumableId: 'removed-resin' })
    await usage('washing', { equipmentId: 'removed-wash' })
    await usage('tracked', { printerId: 'saturn', consumableId: 'grey' })
    const log = silent()

    const upgraded = await upgrade(log)

    expect({
      prints: (await upgraded.listRequests()).map(({ id, printerId }) => ({ id, printerId })).sort((a, b) => a.id.localeCompare(b.id)),
      usage: (await upgraded.listUsage({})).map(({ id, printerId, equipmentId, consumableId }) => ({
        id,
        printerId,
        equipmentId,
        consumableId,
      })),
      cleared: vi
        .mocked(log.warn)
        .mock.calls.map(([fields]) => fields)
        .filter(({ event }) => event === 'data_migration_reference_cleared'),
    }).toEqual({
      prints: [
        { id: 'kept', printerId: 'saturn' },
        { id: 'orphaned', printerId: undefined },
      ],
      usage: expect.arrayContaining([
        { id: 'printing', printerId: undefined, equipmentId: undefined, consumableId: undefined },
        { id: 'washing', printerId: undefined, equipmentId: undefined, consumableId: undefined },
        { id: 'tracked', printerId: 'saturn', equipmentId: undefined, consumableId: 'grey' },
      ]),
      cleared: [
        { event: 'data_migration_reference_cleared', workspace_id: 'farm', table: 'requests', column: 'printer_id', count: 1 },
        { event: 'data_migration_reference_cleared', workspace_id: 'farm', table: 'usage_events', column: 'printer_id', count: 1 },
        { event: 'data_migration_reference_cleared', workspace_id: 'farm', table: 'usage_events', column: 'equipment_id', count: 1 },
        { event: 'data_migration_reference_cleared', workspace_id: 'farm', table: 'usage_events', column: 'consumable_id', count: 1 },
      ],
    })
  })

  it('holds every reference to inventory to an item the workspace has once it upgrades', async () => {
    await released()
    await upgrade()

    await expect(print('misassigned', 'removed-printer')).rejects.toThrow()
  })

  it('changes nothing when its copy runs again', async () => {
    const workspace = await released()
    await workspace.setSettings({ printers: [resin, filament], equipment: [wash], consumables: library })
    const upgraded = await upgrade()

    await backend.database.transaction(async (tx) => await inventoryTablesMigration.run(tx, silent()))

    expect(await upgraded.listInventory('printers')).toEqual([resin, filament])
  })

  it('applies each data migration once across restarts', async () => {
    const workspace = await released()
    await workspace.setSettings({ printers: [resin] })
    await upgrade()

    await upgrade()

    expect({
      applied: (await backend.database.select({ id: applied.id }).from(applied).all()).map(({ id }) => id),
      printers: await (await repository.scoped('farm')).listInventory('printers'),
    }).toEqual({
      applied: [
        '0001_legacy_costing',
        '0002_inventory_tables',
        '0003_markup_percent',
        '0004_request_numbers',
        '0005_detach_rebalanced_prints',
        '0006_request_tracking_tokens',
        '0007_store_connection_duplicates',
        '0008_closed_request_forms',
        '0009_native_social_sign_in_off',
        '0010_estimate_model_revisions',
      ],
      printers: [resin],
    })
  })

  it('turns a stored margin into the markup that prices the same', async () => {
    const workspace = await released()
    await workspace.setSetting('price_calculator', { currency: 'GBP', labourCostPerHour: 18, standardMarginPercent: 25 })

    const upgraded = await upgrade()

    expect(await upgraded.getSetting('price_calculator')).toEqual({ currency: 'GBP', labourCostPerHour: 18, markupPercent: 33.33 })
  })

  it('numbers existing requests in the order they were made', async () => {
    await released()
    for (const [id, createdAt] of [
      ['second', 20],
      ['first', 10],
      ['third', 30],
    ] as const) {
      await backend.database.run(sql`
        INSERT INTO requests (id, workspace_id, name, file_name, file_path, quantity, owner_user_id, created_at, updated_at)
        VALUES (${id}, 'farm', ${id}, ${`${id}.stl`}, ${`${id}.stl`}, 1, 'maker', ${createdAt}, ${createdAt})
      `)
    }

    const upgraded = await upgrade()

    expect(
      (await upgraded.listRequests()).map(({ id, number }) => ({ id, number })).sort((left, right) => left.number - right.number),
    ).toEqual([
      { id: 'first', number: 1 },
      { id: 'second', number: 2 },
      { id: 'third', number: 3 },
    ])
  })

  it('continues numbering after the requests that existed, even once the newest is deleted', async () => {
    await released()
    for (const [id, createdAt] of [
      ['first', 10],
      ['second', 20],
    ] as const) {
      await backend.database.run(sql`
        INSERT INTO requests (id, workspace_id, name, file_name, file_path, quantity, owner_user_id, created_at, updated_at)
        VALUES (${id}, 'farm', ${id}, ${`${id}.stl`}, ${`${id}.stl`}, 1, 'maker', ${createdAt}, ${createdAt})
      `)
    }

    const upgraded = await upgrade()
    await upgraded.deleteRequest('second')
    const model = { name: 'Model', fileName: 'model.stl', filePath: 'todo/model.stl', quantity: 1, ownerUserId: 'maker' }

    expect((await upgraded.getRequest(await upgraded.createRequest(model)))?.number).toBe(3)
  })

  it('gives every existing request a tracking link of its own', async () => {
    await released()
    await print('first')
    await print('second')

    const upgraded = await upgrade()
    const tokens = (await upgraded.listRequests()).map(({ trackingToken }) => trackingToken)

    expect(tokens.every((token) => /^[\w-]{43}$/.test(token))).toBe(true)
    expect(new Set(tokens).size).toBe(2)
  })

  it.each([
    ['without prices shown', { enabled: true, showPrices: false }, true, false],
    ['with prices shown but no rates saved', { enabled: true, showPrices: true }, false, false],
    ['already live with prices and rates', { enabled: true, showPrices: true }, true, true],
    ['switched off', { enabled: false, showPrices: true }, true, false],
  ])('keeps a request form %s from opening on upgrade unless it was live', async (_, form, rates, open) => {
    const workspace = await released()
    await workspace.setSetting('request-form', { ...form, title: 'Prints' })
    if (rates) await workspace.setSetting('price_calculator', { currency: 'GBP' })

    const upgraded = await upgrade()

    expect(await upgraded.getSetting('request-form')).toEqual({ ...form, title: 'Prints', enabled: open })
  })

  it('creates no printers for a workspace whose v1.52 costing never saved any', async () => {
    const workspace = await released()
    await workspace.setSetting('price_calculator', { currency: 'GBP', resinPricePerLitre: 32, equipmentCostPerHour: 2 })

    const upgraded = await upgrade()

    expect({
      printers: await upgraded.listInventory('printers'),
      skipped: await upgraded.getSetting('printers-skipped'),
      materials: (await upgraded.listInventory('consumables')).map(({ id }) => id),
    }).toEqual({ printers: [], skipped: undefined, materials: ['legacy-resin'] })
  })

  it('upgrades v1.52 costing before the copy, so the material most printers priced with comes first', async () => {
    const workspace = await released()
    const elegoo = { ...resin, id: 'elegoo', name: 'Elegoo' }
    await workspace.setSettings({
      price_calculator: {
        currency: 'GBP',
        resinPricePerLitre: 50,
        resinDensityGramsPerMl: 1.1,
        equipmentCostPerHour: 0.4,
        printerCosts: { saturn: { resinPricePerLitre: 32 }, elegoo: { resinPricePerLitre: 32 } },
      },
      printers: [resin, elegoo],
      consumables: [{ id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 }],
    })

    const upgraded = await upgrade()

    expect({
      priceCalculator: await upgraded.getSetting('price_calculator'),
      wear: (await upgraded.listInventory('printers')).map(({ purchasePrice, lifespanHours }) => ({ purchasePrice, lifespanHours })),
      materials: (await upgraded.listInventory('consumables')).map(({ id }) => id),
    }).toEqual({
      priceCalculator: { currency: 'GBP' },
      wear: [
        { purchasePrice: 400, lifespanHours: 1_000 },
        { purchasePrice: 400, lifespanHours: 1_000 },
      ],
      materials: ['legacy-resin-saturn', 'grey', 'legacy-resin'],
    })
  })

  describe('detaching rebalanced past prints', () => {
    const studio: PrinterProfile = { id: 'studio', name: 'Studio', printType: 'resin' }

    /** A workspace that has had both resin printers, with one past print, its estimated printing on `studio`. */
    async function rebalanced(options: { archived?: boolean; automatic?: boolean; printers?: PrinterProfile[] } = {}) {
      await released()
      const workspace = await upgrade()
      await workspace.changeInventory('printers', () => options.printers ?? [resin, studio])
      const id = await workspace.createRequest({
        name: 'Past print',
        fileName: 'past.stl',
        filePath: 'past.stl',
        quantity: 1,
        ownerUserId: 'maker',
        printerId: 'studio',
        automaticPrinterAssignment: options.automatic ?? true,
      })
      if (options.archived ?? true) {
        await backend.database.run(sql`UPDATE requests SET archived_at = 10 WHERE id = ${id}`)
      }
      await workspace.appendUsageEvents([
        {
          id: 'estimate',
          transactionId: 'fill',
          stage: 'printing',
          kind: 'use',
          requestId: id,
          printerId: 'studio',
          amount: 120,
          unit: 'minute',
          estimated: true,
          createdAt: 10,
        },
      ])
      await backend.database.transaction(async (tx) => await detachRebalancedPrintsMigration.run(tx, silent()))
      return { workspace, id }
    }

    async function estimatePrinter() {
      const rows = await backend.database.all<{ printer_id: string | null }>(sql`SELECT printer_id FROM usage_events WHERE id = 'estimate'`)
      return rows[0]?.printer_id ?? null
    }

    it('detaches an archived automatic print from the printer rebalancing gave it', async () => {
      const { workspace, id } = await rebalanced()

      expect(await workspace.getRequest(id)).toMatchObject({ printerId: undefined, requestedPrintType: 'resin' })
    })

    it('detaches its estimated usage from that printer', async () => {
      await rebalanced()

      expect(await estimatePrinter()).toBeNull()
    })

    it('keeps a print someone assigned by hand on its printer', async () => {
      const { workspace, id } = await rebalanced({ automatic: false })

      expect((await workspace.getRequest(id))?.printerId).toBe('studio')
    })

    it('keeps a print still to be printed on its printer', async () => {
      const { workspace, id } = await rebalanced({ archived: false })

      expect((await workspace.getRequest(id))?.printerId).toBe('studio')
    })

    it('keeps a past print on the only printer of its type it could have used', async () => {
      await rebalanced({ printers: [{ ...resin, archived: true }, studio] })

      expect(await estimatePrinter()).toBe('studio')
    })

    it('keeps a past print on an archived printer, which rebalancing never moved prints off', async () => {
      await rebalanced({ printers: [resin, { ...studio, archived: true }, { id: 'third', name: 'Third', printType: 'resin' }] })

      expect(await estimatePrinter()).toBe('studio')
    })
  })
})

describe.each(backends)('keeping one connection per store (%s)', (dialect) => {
  let backend: DatabaseBackend<STLQuestDatabase>
  let repository: DrizzleRepository

  afterEach(async () => await repository?.close())

  /** A database as the release before the unique store index left it, with two workspaces and every earlier data migration run. */
  async function released() {
    if (dialect === 'postgres') {
      const client = postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined })
      await client`DROP SCHEMA public CASCADE`
      await client`DROP SCHEMA IF EXISTS drizzle CASCADE`
      await client`CREATE SCHEMA public`
      await client.end()
    }
    backend =
      dialect === 'postgres' ? PostgreSQLBackend.open(process.env.POSTGRES_TEST_URL!) : new SQLiteBackend(createDatabase(':memory:'))
    await backend.migrateSchema('store_order_requests')
    repository = await DrizzleRepository.create(backend, { initialize: false })
    for (const id of ['farm', 'barn'])
      await backend.database.run(
        sql`INSERT INTO organization (id, name, slug, "createdAt") VALUES (${id}, ${id}, ${id}, ${new Date().toISOString()})`,
      )
    const earlier = dataMigrations.slice(0, dataMigrations.indexOf(storeConnectionDuplicatesMigration))
    for (const { id } of earlier) await backend.database.insert(applied).values({ id, appliedAt: 0 }).run()
  }

  /** Written as the released schema stored it. */
  async function connection(workspace: string, id: string, provider: string, shop: string, createdAt: number) {
    await backend.database.run(sql`
      INSERT INTO store_connections (workspace_id, id, provider, shop, credentials_json, created_at)
      VALUES (${workspace}, ${id}, ${provider}, ${shop}, '{}', ${createdAt})
    `)
  }

  async function ordered(connectionId: string, productId: string, printed = 0) {
    await backend.database.run(sql`
      INSERT INTO store_order_lines (workspace_id, connection_id, order_id, line_id, order_number, product_id, title, quantity, received_at)
      VALUES ('farm', ${connectionId}, ${`order-${productId}`}, 'line-1', '#1001', ${productId}, ${productId}, 1, 0)
    `)
    await backend.database.run(sql`
      INSERT INTO store_product_links (workspace_id, connection_id, product_id, printed, updated_at)
      VALUES ('farm', ${connectionId}, ${productId}, ${printed}, 0)
    `)
  }

  it('keeps the oldest connection to each store in a workspace, and removes each later one with its lines, logging it, keeping its links the oldest lacks', async () => {
    await released()
    await connection('farm', 'later', 'shopify', 'a.myshopify.com', 2)
    await connection('farm', 'oldest', 'shopify', 'a.myshopify.com', 1)
    await connection('farm', 'site', 'woocommerce', 'a.myshopify.com', 3)
    await connection('barn', 'barn-shop', 'shopify', 'a.myshopify.com', 4)
    await ordered('oldest', 'dragon')
    await ordered('later', 'knight')
    await ordered('later', 'dragon', 1)
    const log = silent()

    await backend.initialize(log)

    const farm = await repository.scoped('farm')
    expect({
      farm: (await farm.listStoreConnections()).map(({ id }) => id),
      barn: (await (await repository.scoped('barn')).listStoreConnections()).map(({ id }) => id),
      products: (await farm.listStoreProducts()).map(({ connectionId, productId, link }) => ({
        connectionId,
        productId,
        printed: link?.printed,
      })),
    }).toEqual({
      farm: ['oldest', 'site'],
      barn: ['barn-shop'],
      products: [{ connectionId: 'oldest', productId: 'dragon', printed: false }],
    })
    const left = async (table: 'store_order_lines' | 'store_product_links') =>
      Number(
        (
          await backend.database.get<{ count: number | string }>(
            sql`SELECT count(*) count FROM ${sql.identifier(table)} WHERE connection_id = 'later'`,
          )
        )?.count,
      )
    expect({ lines: await left('store_order_lines'), links: await left('store_product_links') }).toEqual({ lines: 0, links: 0 })
    const keptLinks = await backend.database.all<{ product_id: string; printed: number | boolean }>(
      sql`SELECT product_id, printed FROM store_product_links WHERE connection_id = 'oldest' ORDER BY product_id`,
    )
    expect(keptLinks.map(({ product_id, printed }) => ({ product_id, printed: Boolean(printed) }))).toEqual([
      { product_id: 'dragon', printed: false },
      { product_id: 'knight', printed: false },
    ])
    expect(log.warn).toHaveBeenCalledWith(
      { event: 'store_connection_duplicate_removed', workspace_id: 'farm', connection_id: 'later', provider: 'shopify' },
      expect.any(String),
    )
    expect(await farm.createStoreConnection({ id: 'again', provider: 'shopify', shop: 'a.myshopify.com', credentialsJson: '{}' }, 5)).toBe(
      false,
    )
  })
})

describe.each(backends)('turning provider sign-in in the app off until the app can prove itself (%s)', (dialect) => {
  let backend: DatabaseBackend<STLQuestDatabase>

  afterEach(async () => await backend?.close())

  /** A database as the release before App Attest keys left it, with every earlier data migration run. */
  async function released(nativeSocialSignIn: unknown) {
    if (dialect === 'postgres') {
      const client = postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined })
      await client`DROP SCHEMA public CASCADE`
      await client`DROP SCHEMA IF EXISTS drizzle CASCADE`
      await client`CREATE SCHEMA public`
      await client.end()
    }
    backend =
      dialect === 'postgres' ? PostgreSQLBackend.open(process.env.POSTGRES_TEST_URL!) : new SQLiteBackend(createDatabase(':memory:'))
    await backend.migrateSchema('store_connection_shop')
    const earlier = dataMigrations.slice(0, dataMigrations.indexOf(nativeSocialSignInOffMigration))
    for (const { id } of earlier) await backend.database.insert(applied).values({ id, appliedAt: 0 }).run()
    for (const [key, value] of [
      ['native-social-sign-in', nativeSocialSignIn],
      ['telemetry', { enabled: false }],
    ] as const)
      await backend.database
        .insert(deploymentSettings)
        .values({ key, valueJson: JSON.stringify(value), updatedAt: 0 })
        .run()
  }

  it('drops a switch a super admin turned on while any app could take the sign-in over, and logs it', async () => {
    await released({ enabled: true })
    const log = silent()

    await backend.initialize(log)

    expect(await backend.database.select({ key: deploymentSettings.key }).from(deploymentSettings).all()).toEqual([{ key: 'telemetry' }])
    expect(log.warn).toHaveBeenCalledWith({ event: 'native_social_sign_in_reset' }, expect.any(String))
  })

  it('leaves a switch that was off, logging nothing', async () => {
    await released({ enabled: false })
    const log = silent()

    await backend.initialize(log)

    expect(log.warn).not.toHaveBeenCalled()
  })
})
