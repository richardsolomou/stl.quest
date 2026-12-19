import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../connection'
import { SQLiteBackend } from './sqlite'

describe('SQLiteBackend', () => {
  it('initializes SQLite connection settings and migrations', async () => {
    const backend = new SQLiteBackend(createDatabase(':memory:'))

    await backend.initialize({ info: () => undefined, warn: () => undefined })

    expect({
      foreignKeys: (await backend.database.get<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`))?.foreign_keys,
      migrations: (await backend.database.get<{ count: number }>(sql`SELECT count(*) count FROM __drizzle_migrations`))?.count,
    }).toEqual({ foreignKeys: 1, migrations: 69 })
    backend.close()
  })

  it('keeps every Shopify store, its orders and its products when WooCommerce joins the store providers', async () => {
    const backend = new SQLiteBackend(createDatabase(':memory:'))
    await backend.migrateSchema('printer_pinned_rate')
    // Raw SQL, as the release before WooCommerce stored them.
    await backend.database.run(sql`INSERT INTO organization (id, name, slug, "createdAt") VALUES ('farm', 'Farm', 'farm', '2026-12-01')`)
    await backend.database.run(sql`
      INSERT INTO store_connections (workspace_id, id, provider, shop, credentials_json, webhook_id, created_at, received_at)
      VALUES ('farm', 'shop', 'shopify', 'farm.myshopify.com', '{"sealed":true}', 'gid://shopify/WebhookSubscription/1', 1, 2)
    `)
    await backend.database.run(sql`
      INSERT INTO store_order_lines (workspace_id, connection_id, order_id, line_id, order_number, product_id, title, quantity, received_at)
      VALUES ('farm', 'shop', '1001', '1', '#1001', 'dragon', 'Dragon', 2, 2)
    `)
    await backend.database.run(sql`
      INSERT INTO store_product_links (workspace_id, connection_id, product_id, printed, updated_at) VALUES ('farm', 'shop', 'dragon', 0, 3)
    `)

    await backend.migrateSchema()
    await backend.database.run(sql`
      INSERT INTO store_connections (workspace_id, id, provider, shop, credentials_json, created_at)
      VALUES ('farm', 'site', 'woocommerce', 'https://shop.example.com', '{"sealed":true}', 4)
    `)

    expect({
      connections: await backend.database.all(sql`SELECT id, provider, shop, webhook_id, received_at FROM store_connections ORDER BY id`),
      lines: await backend.database.all(sql`SELECT connection_id, order_id, product_id, quantity FROM store_order_lines`),
      links: await backend.database.all(sql`SELECT connection_id, product_id, printed FROM store_product_links`),
      foreignKeyProblems: await backend.database.all(sql`PRAGMA foreign_key_check`),
    }).toEqual({
      connections: [
        { id: 'shop', provider: 'shopify', shop: 'farm.myshopify.com', webhook_id: 'gid://shopify/WebhookSubscription/1', received_at: 2 },
        { id: 'site', provider: 'woocommerce', shop: 'https://shop.example.com', webhook_id: null, received_at: null },
      ],
      lines: [{ connection_id: 'shop', order_id: '1001', product_id: 'dragon', quantity: 2 }],
      links: [{ connection_id: 'shop', product_id: 'dragon', printed: 0 }],
      foreignKeyProblems: [],
    })
    backend.close()
  })

  it('keeps every store order line and unfinished operation when order lines learn their requests', async () => {
    const backend = new SQLiteBackend(createDatabase(':memory:'))
    await backend.migrateSchema('woocommerce_stores')
    // Raw SQL, as the release before order requests stored them.
    await backend.database.run(sql`INSERT INTO organization (id, name, slug, "createdAt") VALUES ('farm', 'Farm', 'farm', '2026-12-01')`)
    await backend.database.run(sql`
      INSERT INTO store_connections (workspace_id, id, provider, shop, credentials_json, created_at)
      VALUES ('farm', 'shop', 'shopify', 'farm.myshopify.com', '{"sealed":true}', 1)
    `)
    await backend.database.run(sql`
      INSERT INTO store_order_lines (workspace_id, connection_id, order_id, line_id, order_number, product_id, title, quantity, received_at)
      VALUES ('farm', 'shop', '1001', '1', '#1001', 'dragon', 'Dragon', 2, 2)
    `)
    await backend.database.run(sql`
      INSERT INTO operations (id, workspace_id, kind, request_id, payload_json, state, created_at, updated_at)
      VALUES ('repeat', 'farm', 'repeat', 'source', '{"kind":"repeat"}', 'assets_moved', 3, 4)
    `)

    await backend.migrateSchema()
    await backend.database.run(sql`
      INSERT INTO operations (id, workspace_id, kind, request_id, payload_json, state, created_at, updated_at)
      VALUES ('copy', 'farm', 'copyModel', 'made', '{"kind":"copyModel"}', 'prepared', 5, 5)
    `)

    expect({
      lines: await backend.database.all(
        sql`SELECT connection_id, order_id, line_id, product_id, quantity, request_id FROM store_order_lines`,
      ),
      operations: await backend.database.all(sql`SELECT id, kind, request_id, state FROM operations ORDER BY created_at`),
      foreignKeyProblems: await backend.database.all(sql`PRAGMA foreign_key_check`),
    }).toEqual({
      lines: [{ connection_id: 'shop', order_id: '1001', line_id: '1', product_id: 'dragon', quantity: 2, request_id: null }],
      operations: [
        { id: 'repeat', kind: 'repeat', request_id: 'source', state: 'assets_moved' },
        { id: 'copy', kind: 'copyModel', request_id: 'made', state: 'prepared' },
      ],
      foreignKeyProblems: [],
    })
    await expect(
      backend.database.run(sql`
        UPDATE store_order_lines SET request_id = 'missing' WHERE line_id = '1'
      `),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/FOREIGN KEY/) } })
    backend.close()
  })

  it('keeps the connection open when a shared backend closes', async () => {
    const backend = new SQLiteBackend(createDatabase(':memory:'))

    backend.shared().close()

    expect(await backend.database.get<{ value: number }>(sql`SELECT 1 value`)).toEqual({ value: 1 })
    backend.close()
  })

  it('recognizes nested unique constraint errors', () => {
    const backend = new SQLiteBackend(createDatabase(':memory:'))
    const error = new Error('query failed', { cause: Object.assign(new Error('unique'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }) })

    expect(backend.isUniqueConstraintError(error)).toBe(true)
    backend.close()
  })
})
