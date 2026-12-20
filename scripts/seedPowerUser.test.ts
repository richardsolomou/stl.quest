import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const adminUrl = process.env.POSTGRES_TEST_URL

// The demo seed runs as `just seed-power` does, against a database of its own, so a value PostgreSQL rejects but
// SQLite stores, such as a fractional timestamp in a bigint column, fails here and not only on an operator's machine.
describe.skipIf(!adminUrl)('seedPowerUser on PostgreSQL', () => {
  const database = `stlquest_seed_${process.pid}`
  let databaseUrl: string
  let root: string

  // Vitest runs this body while collecting even when the suite is skipped, so the URL is built only once it runs.
  beforeAll(async () => {
    databaseUrl = Object.assign(new URL(adminUrl!), { pathname: `/${database}` }).href
    root = mkdtempSync(path.join(os.tmpdir(), 'stlquest-seed-power-'))
    await admin((client) => client.unsafe(`CREATE DATABASE ${database}`))
  })

  afterAll(async () => {
    await admin((client) => client.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    rmSync(root, { recursive: true, force: true })
  })

  it('seeds the demo print farm', { timeout: 180_000 }, async () => {
    await promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/seedPowerUser.ts'], {
      env: { ...process.env, DATABASE_URL: databaseUrl, DATA_DIR: path.join(root, 'data'), PRINTS_DIR: path.join(root, 'prints') },
    })

    const client = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    try {
      const [{ requests }] = await client`SELECT count(*)::int AS requests FROM requests`
      const [{ events }] = await client`SELECT count(*)::int AS events FROM usage_events`
      expect(requests).toBeGreaterThan(0)
      expect(events).toBeGreaterThan(0)
    } finally {
      await client.end()
    }
  })

  async function admin(run: (client: postgres.Sql) => Promise<unknown>) {
    const client = postgres(adminUrl!, { max: 1, onnotice: () => undefined })
    try {
      await run(client)
    } finally {
      await client.end()
    }
  }
})
