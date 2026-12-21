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
    }).toEqual({ foreignKeys: 1, migrations: 77 })
    backend.close()
  })

  it('stamps the estimates the release before wrote with their model’s revision, and counts that release’s writes after a rollback', async () => {
    const backend = new SQLiteBackend(createDatabase(':memory:'))
    await backend.migrateSchema('plate_model_revision')
    // Raw SQL, as the release before estimate revisions stored them: one request replaced once, one never.
    await backend.database.run(sql`INSERT INTO organization (id, name, slug, "createdAt") VALUES ('farm', 'Farm', 'farm', '2026-12-01')`)
    await backend.database.run(sql`
      INSERT INTO requests (id, workspace_id, name, quantity, tracking_token, created_at, updated_at, contact_name, contact_email, file_name, file_path, model_revision)
      VALUES
        ('replaced', 'farm', 'Replaced', 1, 'token-replaced', 1, 1, 'Ada', 'ada@example.com', 'a.stl', 'todo/a.stl', 1),
        ('original', 'farm', 'Original', 1, 'token-original', 1, 1, 'Ada', 'ada@example.com', 'b.stl', 'todo/b.stl', 0)
    `)
    await backend.database.run(sql`
      INSERT INTO quoting_presets (workspace_id, id, position, name, engine, machine_profile, process_profile, filament_profile, digest, created_at, updated_at)
      VALUES ('farm', 'pla', 0, 'PLA', 'orcaslicer', '{}', '{}', '{}', 'd', 1, 1)
    `)
    await backend.database.run(sql`
      INSERT INTO estimate_jobs (workspace_id, id, request_id, preset_id, preset_digest, model_path, status, attempts, claimed_at, lease_expires_at, seconds, grams)
      VALUES
        ('farm', 'job-replaced', 'replaced', 'pla', 'd', 'todo/a.stl', 'done', 1, 2, 3, 600, 5),
        ('farm', 'job-original', 'original', 'pla', 'd', 'todo/b.stl', 'done', 1, 2, 3, 600, 5)
    `)

    await backend.initialize({ info: () => undefined, warn: () => undefined })
    const stamped = await backend.database.all(sql`SELECT id, model_revision FROM estimate_jobs ORDER BY id`)
    // That release, run again after a rollback: it replaces a model, dropping its estimate, and slices the new model
    // without a revision; and it moves another model between stages.
    await backend.database.run(sql`UPDATE requests SET file_name = 'b.stl', file_path = 'todo/b.stl', updated_at = 4 WHERE id = 'original'`)
    await backend.database.run(sql`DELETE FROM estimate_jobs WHERE id = 'job-original'`)
    await backend.database.run(sql`
      INSERT INTO estimate_jobs (workspace_id, id, request_id, preset_id, preset_digest, model_path, status, attempts, claimed_at, lease_expires_at, seconds, grams)
      VALUES ('farm', 'job-original-again', 'original', 'pla', 'd', 'todo/b.stl', 'done', 1, 5, 6, 900, 7)
    `)
    await backend.database.run(sql`UPDATE requests SET file_path = 'done/a.stl', updated_at = 4 WHERE id = 'replaced'`)

    expect({
      // Each estimate that release left describes its request's model as it stands.
      stamped,
      // One it writes after the rollback matches no revision, so it never pairs with a plate and is sliced again.
      jobs: await backend.database.all(sql`SELECT id, model_revision FROM estimate_jobs ORDER BY id`),
      requests: await backend.database.all(sql`SELECT id, model_revision FROM requests ORDER BY id`),
    }).toEqual({
      stamped: [
        { id: 'job-original', model_revision: 0 },
        { id: 'job-replaced', model_revision: 1 },
      ],
      jobs: [
        { id: 'job-original-again', model_revision: -1 },
        { id: 'job-replaced', model_revision: 1 },
      ],
      requests: [
        { id: 'original', model_revision: 1 },
        { id: 'replaced', model_revision: 1 },
      ],
    })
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
    await backend.migrateSchema('stage_emails')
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
