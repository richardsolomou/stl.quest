import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { recordedPrints } from '../core/estimateCalibration'
import { nextEstimateClaim, presetEstimateReports } from '../core/slicerEstimates'
import { PostgreSQLBackend } from './backends/postgres'
import { SQLiteBackend } from './backends/sqlite'
import { createDatabase } from './connection'
import { DrizzleRepository } from './repository'
import { user } from './schema'
import type { DatabaseBackend } from './backend'
import type { STLQuestDatabase } from './connection'

const backends = process.env.POSTGRES_TEST_URL ? (['sqlite', 'postgres'] as const) : (['sqlite'] as const)

describe.each(backends)('upgrading to verified model revisions (%s)', (dialect) => {
  let backend: DatabaseBackend<STLQuestDatabase>
  let repository: DrizzleRepository

  afterEach(async () => await repository?.close())

  /** A database as the release before estimate revisions left it, with a workspace and its owner. */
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
    await backend.migrateSchema('plate_model_revision')
    repository = await DrizzleRepository.create(backend, { initialize: false })
    const now = new Date()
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
    await backend.database.run(sql`
      INSERT INTO quoting_presets (workspace_id, id, position, name, engine, machine_profile, process_profile, filament_profile, digest, created_at, updated_at)
      VALUES ('farm', 'pla', 0, 'PLA', 'orcaslicer', '{}', '{}', '{}', 'd', 1, 1)
    `)
  }

  /** Written as the release before stored them: a request with a model, its estimate, and a recorded plate of it. */
  async function legacyPrint(id: string, modelRevision: number, plateNumber: number) {
    await backend.database.run(sql`
      INSERT INTO requests (id, workspace_id, name, quantity, owner_user_id, tracking_token, created_at, updated_at, file_name, file_path, model_revision)
      VALUES (${id}, 'farm', ${id}, 1, 'maker', ${`token-${id}`}, 1, 1, ${`${id}.stl`}, ${`todo/${id}.stl`}, ${modelRevision})
    `)
    await backend.database.run(sql`
      INSERT INTO estimate_jobs (workspace_id, id, request_id, preset_id, preset_digest, model_path, status, attempts, claimed_at, lease_expires_at, seconds, grams)
      VALUES ('farm', ${`job-${id}`}, ${id}, 'pla', 'd', ${`todo/${id}.stl`}, 'done', 1, 2, 3, 3600, 20)
    `)
    await backend.database.run(sql`
      INSERT INTO plates (id, workspace_id, number, other_stuff, transaction_id, source, method, unit, minutes, other_amount, overhead_amount, recorded_at, created_at, updated_at)
      VALUES (${`plate-${id}`}, 'farm', ${plateNumber}, 0, ${`tx-${id}`}, 'file', 'measured', 'g', 60, 0, 0, 2, 1, 2)
    `)
    await backend.database.run(sql`
      INSERT INTO plate_items (workspace_id, plate_id, request_id, copies, amount, minutes, model_revision)
      VALUES ('farm', ${`plate-${id}`}, ${id}, 1, 20, 60, ${modelRevision})
    `)
  }

  async function sliceEverything(farm: DrizzleRepository) {
    const now = Date.now()
    for (let index = 0; ; index++) {
      const { job } = await farm.claimEstimateJob(
        (candidates, presets, printers) =>
          nextEstimateClaim(candidates, presets, new Map(printers.map((printer) => [printer.id, printer.printType])), now),
        { id: `slice-${index}`, claimedAt: now, leaseExpiresAt: now + 60_000 },
      )
      if (!job) return
      await farm.finishEstimateJob(job.id, () => ({ status: 'done', seconds: 3600, grams: 20, engineVersion: '2.5.4', completedAt: now }))
    }
  }

  it('pairs no plate or estimate from before the upgrade, keeps their plates in the geometry fit, and pairs those made after', async () => {
    await released()
    // A plate printed while the request had only a link, then a model copied onto it without a new revision: the plate
    // and the copied model's estimate share revision 0, though the plate printed whatever the link named.
    await legacyPrint('copied', 0, 1)
    // Two uploads that raced: the revision rose twice, and the estimate kept may be of the first file while the plate
    // printed the second.
    await legacyPrint('raced', 2, 2)

    await backend.initialize({ info: () => undefined, warn: () => undefined })
    const farm = await repository.scoped('farm')
    const fresh = await farm.createRequest({
      name: 'fresh',
      fileName: 'fresh.stl',
      filePath: 'todo/fresh.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const upgraded = await farm.estimateJobsFor(['copied', 'raced'])
    // The admin counters count only estimates of a known model revision.
    const counted = await farm.estimateJobCounts()
    // This release slices every model again, and records a plate of the one made after the upgrade.
    await sliceEverything(farm)
    await farm.createPlate({ id: 'plate-fresh', otherStuff: false, items: [{ requestId: fresh, copies: 1 }], createdAt: 3 })
    await farm.recordPlate('plate-fresh', 4, () => ({
      recording: {
        transactionId: 'tx-fresh',
        source: 'file',
        unit: 'g',
        minutes: 60,
        overheadAmount: 0,
        otherAmount: 0,
        method: 'measured',
        recordedAt: 4,
      },
      items: [{ requestId: fresh, copies: 1, amount: 20, minutes: 60 }],
      events: [],
      superseded: [],
    }))

    const items = await farm.recordedPlateItems(10)
    const compared: string[] = []
    const [report] = presetEstimateReports(
      await farm.listInventory('quotingPresets'),
      await farm.estimateJobCounts(),
      await farm.estimateJobsFor(['copied', 'raced', fresh]),
      recordedPrints(items),
      (prints) => {
        compared.push(...prints.map(({ requestId }) => requestId))
        return { prints: prints.length }
      },
    )
    expect({
      // Neither estimate can be shown to be of the model the request has, so neither is current.
      upgraded: upgraded
        .map(({ requestId, modelRevision }) => ({ requestId, modelRevision }))
        .sort((a, b) => a.requestId.localeCompare(b.requestId)),
      counted,
      // The geometry fit reads every plate as the release before did.
      geometry: items
        .map(({ requestId, modelRevisionVerified }) => ({ requestId, modelRevisionVerified }))
        .sort((a, b) => a.requestId.localeCompare(b.requestId)),
      slicer: report.accuracy.slicer.prints,
      compared,
    }).toEqual({
      upgraded: [
        { requestId: 'copied', modelRevision: -1 },
        { requestId: 'raced', modelRevision: -1 },
      ],
      counted: [],
      geometry: [
        { requestId: 'copied', modelRevisionVerified: false },
        { requestId: 'raced', modelRevisionVerified: false },
        { requestId: fresh, modelRevisionVerified: true },
      ].sort((a, b) => a.requestId.localeCompare(b.requestId)),
      slicer: 1,
      compared: [fresh],
    })
  })

  it('slices no mesh the release before kept from another model, and pairs a new plate once the model’s own mesh is ready', async () => {
    await released()
    // Two uploads that raced onto a request with only a link left it with the second model and the first one's mesh.
    await backend.database.run(sql`
      INSERT INTO requests (id, workspace_id, name, quantity, owner_user_id, tracking_token, created_at, updated_at, file_name, file_path, mesh_path, model_revision)
      VALUES ('raced', 'farm', 'raced', 1, 'maker', 'token-raced', 1, 1, 'second.step', 'todo/second.step', 'meshes/first.stl', 2)
    `)
    await backend.initialize({ info: () => undefined, warn: () => undefined })
    const farm = await repository.scoped('farm')
    // This release prints the request and records the plate.
    await farm.createPlate({ id: 'plate-raced', otherStuff: false, items: [{ requestId: 'raced', copies: 1 }], createdAt: 3 })
    await farm.recordPlate('plate-raced', 4, () => ({
      recording: {
        transactionId: 'tx-raced',
        source: 'file',
        unit: 'g',
        minutes: 60,
        overheadAmount: 0,
        otherAmount: 0,
        method: 'measured',
        recordedAt: 4,
      },
      items: [{ requestId: 'raced', copies: 1, amount: 20, minutes: 60 }],
      events: [],
      superseded: [],
    }))
    const compared = async () => {
      const ids: string[] = []
      presetEstimateReports(
        await farm.listInventory('quotingPresets'),
        await farm.estimateJobCounts(),
        await farm.estimateJobsFor(['raced']),
        recordedPrints(await farm.recordedPlateItems(10)),
        (prints) => {
          ids.push(...prints.map(({ requestId }) => requestId))
          return { prints: prints.length }
        },
      )
      return ids
    }

    await sliceEverything(farm)
    const staleMesh = { jobs: (await farm.estimateJobsFor(['raced'])).length, compared: await compared() }
    // The asset worker tessellates the model the request has.
    await backend.database.run(sql`UPDATE requests SET mesh_path = 'meshes/second.stl' WHERE id = 'raced'`)
    await sliceEverything(farm)

    expect({
      staleMesh,
      jobs: (await farm.estimateJobsFor(['raced'])).map(({ modelPath, modelRevision }) => ({ modelPath, modelRevision })),
      compared: await compared(),
    }).toEqual({
      staleMesh: { jobs: 0, compared: [] },
      jobs: [{ modelPath: 'meshes/second.stl', modelRevision: 2 }],
      compared: ['raced'],
    })
  })

  it('counts a model the release before puts on a request after a rollback, once, and none of its other writes', async () => {
    await released()
    await legacyPrint('replaced', 0, 1)
    await backend.initialize({ info: () => undefined, warn: () => undefined })
    const revision = async () =>
      (await backend.database.get<{ model_revision: number }>(sql`SELECT model_revision FROM requests WHERE id = 'replaced'`))
        ?.model_revision

    // That release locks the row by writing the file name to itself when it measures a model.
    await backend.database.run(sql`UPDATE requests SET file_name = file_name WHERE id = 'replaced'`)
    const measured = await revision()
    // It replaces the model under the same name through its operation journal, and raises the revision itself.
    await backend.database.run(sql`
      INSERT INTO operations (id, workspace_id, kind, request_id, upload_id, payload_json, state, created_at, updated_at)
      VALUES ('attach-1', 'farm', 'attach', 'replaced', 'upload-1', '{}', 'assets_moved', 5, 5)
    `)
    const completion = sql`
      UPDATE requests SET file_name = 'replaced.stl', file_path = 'todo/replaced.stl', model_revision = model_revision + 1, updated_at = 6
      WHERE id = 'replaced'
    `
    await backend.database.run(completion)
    await backend.database.run(sql`UPDATE operations SET state = 'committed' WHERE id = 'attach-1'`)
    const replaced = await revision()
    // A second completion of the same upload that read it unfinished, as two instances of that release could.
    await backend.database.run(completion)
    // It slices the new model without a revision.
    await backend.database.run(sql`DELETE FROM estimate_jobs WHERE id = 'job-replaced'`)
    await backend.database.run(sql`
      INSERT INTO estimate_jobs (workspace_id, id, request_id, preset_id, preset_digest, model_path, status, attempts, claimed_at, lease_expires_at, seconds, grams)
      VALUES ('farm', 'job-again', 'replaced', 'pla', 'd', 'todo/replaced.stl', 'done', 1, 7, 8, 900, 7)
    `)

    expect({
      measured,
      replaced,
      repeated: await revision(),
      jobs: (await (await repository.scoped('farm')).estimateJobsFor(['replaced'])).map(({ id, modelRevision }) => ({ id, modelRevision })),
    }).toEqual({ measured: 0, replaced: 1, repeated: 1, jobs: [{ id: 'job-again', modelRevision: -1 }] })
  })
})
