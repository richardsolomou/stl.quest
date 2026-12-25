import Database from 'better-sqlite3'
import { and, count, eq, inArray, sql as drizzleSql } from 'drizzle-orm'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PostgreSQLBackend } from './backends/postgres'
import { DrizzleRepository } from './repository'
import { databasePath } from './paths'
import { createDatabase, rawDatabase } from './connection'
import type { AccountRole, AssetGenerationStage, NewPrintRequest, PrinterProfile, WorkspaceRole } from '../core/types'
import { PUSH_DEVICES_PER_USER } from '../core/pushDevices'
import { MAX_WORKSPACE_NAME_LENGTH } from '../core/workspaces'
import { ESTIMATE_CANDIDATE_LIMIT, nextEstimateClaim } from '../core/slicerEstimates'
import type { UsageEvent } from '../core/usage'
import type { Consumable, ResinConsumable } from '../core/consumables'
import type { EquipmentItem } from '../core/equipment'
import type { InventoryItems, InventoryKind } from '../core/inventory'
import type { StoreOrder } from '../core/storeOrders'
import {
  account,
  assetGenerationJobs,
  member,
  operations,
  organization,
  pendingOrders,
  printGroups,
  requests,
  requestStageEmails,
  requestStatuses,
  session,
  subscription,
  uploadSessions,
  user,
} from './schema'

async function insertUser(
  repository: DrizzleRepository,
  values: { id: string; name: string; email: string; accountRole?: AccountRole; workspaceRole?: WorkspaceRole; color?: string },
) {
  const now = new Date()
  await repository.database
    .insert(user)
    .values({ ...values, role: values.accountRole ?? 'requester', emailVerified: true, createdAt: now, updatedAt: now })
    .run()
  await repository.addWorkspaceMember(values.id, values.workspaceRole ?? 'member')
}

async function stock<Kind extends InventoryKind>(
  repository: Pick<DrizzleRepository, 'changeInventory'>,
  kind: Kind,
  items: InventoryItems[Kind][],
) {
  await repository.changeInventory(kind, (current) => [...current, ...items])
}

function sortBy<T>(items: T[], key: (item: T) => string) {
  return [...items].sort((left, right) => key(left).localeCompare(key(right)))
}

const contractBackends = process.env.POSTGRES_TEST_URL ? (['sqlite', 'postgres'] as const) : (['sqlite'] as const)

describe.each(contractBackends)('DrizzleRepository contract (%s)', (backend) => {
  let repository: DrizzleRepository

  beforeAll(async () => {
    if (backend !== 'postgres') return
    const url = process.env.POSTGRES_TEST_URL!
    if (!new URL(url).pathname.endsWith('_test')) throw new Error('POSTGRES_TEST_URL must name a database ending in _test')
    const client = postgres(url, { max: 1 })
    await client`DROP SCHEMA public CASCADE`
    await client`DROP SCHEMA IF EXISTS drizzle CASCADE`
    await client`CREATE SCHEMA public`
    await client.end()
    // The first open runs every migration, which on a slow machine takes longer than the setup of one test may.
    await (await DrizzleRepository.create(PostgreSQLBackend.open(url))).close()
    await truncatePostgreSQL(url)
  }, 60_000)

  beforeEach(async () => {
    repository =
      backend === 'postgres'
        ? await DrizzleRepository.create(PostgreSQLBackend.open(process.env.POSTGRES_TEST_URL!))
        : await DrizzleRepository.create(createDatabase(':memory:'))
    await insertUser(repository, { id: 'maker', name: 'Maker', email: 'maker@example.com' })
    await insertUser(repository, { id: 'other', name: 'Other', email: 'other@example.com' })
    await insertUser(repository, { id: 'owner', name: 'Owner', email: 'owner@example.com' })
    await insertUser(repository, { id: 'attacker', name: 'Attacker', email: 'attacker@example.com' })
  })
  afterEach(async () => {
    await repository.close()
    if (backend === 'postgres') await truncatePostgreSQL(process.env.POSTGRES_TEST_URL!)
  })

  afterAll(async () => {
    if (backend === 'postgres') await resetPostgreSQL(process.env.POSTGRES_TEST_URL!)
  })

  async function reopenRepository() {
    return backend === 'postgres'
      ? await DrizzleRepository.create(PostgreSQLBackend.open(process.env.POSTGRES_TEST_URL!))
      : await DrizzleRepository.create(repository.database, { ownsDatabase: false })
  }

  it('claims the oldest request past a full page of newer ones, stores its estimate, and then has nothing to claim', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
    try {
      const profiles = { machine: '{}', process: '{}', filament: '{}' }
      await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'PLA', engine: 'orcaslicer', profiles, digest: 'd' }])
      const oldest = await repository.createRequest({
        name: 'Old',
        fileName: 'old.stl',
        filePath: 'models/old.stl',
        quantity: 1,
        ownerUserId: 'maker',
      })
      for (let index = 0; index < ESTIMATE_CANDIDATE_LIMIT; index++) {
        vi.setSystemTime(Date.now() + 1000)
        await repository.createRequest({
          name: `New ${index}`,
          fileName: 'new.3mf',
          filePath: `models/new-${index}.3mf`,
          quantity: 1,
          ownerUserId: 'maker',
        })
      }
      const now = Date.now()
      const choose: Parameters<DrizzleRepository['claimEstimateJob']>[0] = (candidates, presets, printers) =>
        nextEstimateClaim(candidates, presets, new Map(printers.map((printer) => [printer.id, printer.printType])), now)
      const lease = { claimedAt: now, leaseExpiresAt: now + 60_000 }

      const claimed = await repository.claimEstimateJob(choose, { id: 'claim-1', ...lease })
      const stored = await repository.finishEstimateJob('claim-1', () => ({
        status: 'done',
        seconds: 60,
        grams: 2.5,
        engineVersion: '2.5.4',
        completedAt: now,
      }))

      expect(claimed).toMatchObject({
        job: { id: 'claim-1', requestId: oldest, presetDigest: 'd', modelPath: 'models/old.stl', status: 'claimed', attempts: 1 },
        preset: { id: 'pla' },
        abandoned: 0,
      })
      expect(stored).toMatchObject({ id: 'claim-1', status: 'done', seconds: 60, grams: 2.5, engineVersion: '2.5.4' })
      expect((await repository.estimateJob('claim-1'))?.current.request).toEqual({ filePath: 'models/old.stl', modelRevision: 0 })
      expect(await repository.claimEstimateJob(choose, { id: 'claim-2', ...lease })).toEqual({ abandoned: 0 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the estimate rows of more requests than one statement binds, and counts each preset digest’s rows by outcome', async () => {
    const profiles = { machine: '{}', process: '{}', filament: '{}' }
    await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'PLA', engine: 'orcaslicer', profiles, digest: 'd' }])
    const now = Date.now()
    const choose: Parameters<DrizzleRepository['claimEstimateJob']>[0] = (candidates, presets, printers) =>
      nextEstimateClaim(candidates, presets, new Map(printers.map((printer) => [printer.id, printer.printType])), now)
    const estimated: string[] = []
    for (const outcome of ['done', 'failed', 'claimed'] as const) {
      estimated.push(
        await repository.createRequest({
          name: outcome,
          fileName: 'a.stl',
          filePath: `models/${outcome}.stl`,
          quantity: 1,
          ownerUserId: 'maker',
        }),
      )
      await repository.claimEstimateJob(choose, { id: outcome, claimedAt: now, leaseExpiresAt: now + 60_000 })
      if (outcome === 'done')
        await repository.finishEstimateJob(outcome, () => ({
          status: 'done',
          seconds: 60,
          grams: 2,
          engineVersion: '2.5.4',
          completedAt: now,
        }))
      if (outcome === 'failed')
        await repository.finishEstimateJob(outcome, () => ({ status: 'failed', failureCode: 'timeout', completedAt: now }))
    }
    const unknown = Array.from({ length: 1_200 }, (_, index) => `missing-${index}`)

    const jobs = await repository.estimateJobsFor([...unknown.slice(0, 600), ...estimated, ...unknown.slice(600), estimated[0]])
    const counts = await repository.estimateJobCounts()

    expect(jobs.map(({ id, requestId }) => ({ id, requestId })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'claimed', requestId: estimated[2] },
      { id: 'done', requestId: estimated[0] },
      { id: 'failed', requestId: estimated[1] },
    ])
    expect(counts.sort((a, b) => a.status.localeCompare(b.status))).toEqual([
      { presetId: 'pla', presetDigest: 'd', status: 'claimed', count: 1 },
      { presetId: 'pla', presetDigest: 'd', status: 'done', count: 1 },
      { presetId: 'pla', presetDigest: 'd', status: 'failed', failureCode: 'timeout', count: 1 },
    ])
    const otherRepository = await repository.scoped((await repository.createWorkspace({ id: 'maker' }, 'Other')).id)
    expect([await otherRepository.estimateJobsFor(estimated), await otherRepository.estimateJobCounts()]).toEqual([[], []])
  })

  it('gives up more exhausted claims at once than either database binds in one statement', async () => {
    const profiles = { machine: '{}', process: '{}', filament: '{}' }
    await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'PLA', engine: 'orcaslicer', profiles, digest: 'd' }])
    const requestId = await repository.createRequest({
      name: 'A',
      fileName: 'a.stl',
      filePath: 'models/a.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const lease = { claimedAt: Date.now(), leaseExpiresAt: Date.now() + 60_000 }
    const claim = { requestId, presetId: 'pla', presetDigest: 'd', modelPath: 'models/a.stl', modelRevision: 0, attempts: 3 }
    await repository.claimEstimateJob(() => ({ claim, abandoned: [] }), { id: 'exhausted', ...lease })
    // A scan that pages deep gathers the claims it gives up from every page, past SQLite's and PostgreSQL's limits.
    const abandoned = ['exhausted', ...Array.from({ length: 70_000 }, (_, index) => `gone-${index}`)]

    expect(await repository.claimEstimateJob(() => ({ abandoned }), { id: 'unused', ...lease })).toEqual({ abandoned: 70_001 })
    expect((await repository.estimateJob('exhausted'))?.job).toMatchObject({ status: 'failed', failureCode: 'abandoned' })
  })

  it('keeps Spoolman spools until the workspace disconnects', async () => {
    const spool = { id: 1, filamentId: 10, material: 'PLA', remainingGrams: 600, archived: true }
    await repository.connectSpoolman('hash', 1)
    await repository.receiveSpoolman({ replace: [spool] }, 2, 10)
    await repository.receiveSpoolman({ upsert: { ...spool, id: 2, archived: false } }, 3, 10)
    // PostgreSQL stores the flag as an integer, so it is read for truthiness, as stock reads it.
    expect((await repository.listSpoolmanSpools()).map(({ id, archived }) => [id, archived ? 'archived' : 'in use'])).toEqual([
      [1, 'archived'],
      [2, 'in use'],
    ])
    await repository.disconnectSpoolman()
    expect(await repository.listSpoolmanSpools()).toEqual([])
  })

  it('keeps spools to add to Spoolman until the workspace disconnects', async () => {
    const restock = { id: 'r1', filamentId: 10, filamentName: 'Black', grams: 1000, status: 'queued' as const, createdAt: 1, updatedAt: 1 }
    expect(await repository.queueSpoolmanRestocks([restock], 10)).toBe('disconnected')
    await repository.connectSpoolman('hash', 1)
    expect(await repository.queueSpoolmanRestocks([restock], 10)).toBe('queued')
    expect(await repository.listSpoolmanRestocks()).toEqual([restock])
    await repository.disconnectSpoolman()
    expect(await repository.listSpoolmanRestocks()).toEqual([])
  })

  it('refuses more spools to add to Spoolman than may wait at once', async () => {
    await repository.connectSpoolman('hash', 1)
    const restock = (id: string) => ({ id, filamentId: 10, status: 'queued' as const, createdAt: 1, updatedAt: 1 })
    await repository.queueSpoolmanRestocks([restock('r1')], 2)
    expect(await repository.queueSpoolmanRestocks([restock('r2'), restock('r3')], 2)).toBe('full')
  })

  describe('stage emails', () => {
    const contactRequest = async () =>
      await repository.createRequest({
        name: 'Bracket',
        quantity: 2,
        ownerUserId: null,
        sourceUrl: 'https://example.com/bracket',
        contact: { name: 'Casey', email: 'casey@example.com' },
      })

    it('claims each stage of a request once per window', async () => {
      const id = await contactRequest()
      expect(await repository.claimStageEmail(id, 'printing', 1_000, 600)).toBe(true)
      expect(await repository.claimStageEmail(id, 'printing', 1_599, 600)).toBe(false)
      expect(await repository.claimStageEmail(id, 'finishing', 1_599, 600)).toBe(true)
      expect(await repository.claimStageEmail(id, 'printing', 1_600, 600)).toBe(true)
      expect(await repository.claimStageEmail(id, 'printing', 1_700, 600)).toBe(false)
    })

    it('gives one of two claims at the same moment the email', async () => {
      const id = await contactRequest()
      const claims = await Promise.all([1, 2, 3].map(() => repository.claimStageEmail(id, 'ready', 1_000, 600)))
      expect(claims.filter(Boolean)).toHaveLength(1)
    })

    it('keeps another workspace’s claims apart', async () => {
      const id = await contactRequest()
      const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      await expect(other.claimStageEmail(id, 'ready', 1_000, 600)).rejects.toThrow()
      expect(await repository.claimStageEmail(id, 'ready', 1_000, 600)).toBe(true)
    })

    it('drops a request’s claims with the request', async () => {
      const id = await contactRequest()
      await repository.claimStageEmail(id, 'ready', 1_000, 600)
      await repository.deleteRequest(id)
      expect(await repository.database.select().from(requestStageEmails).all()).toEqual([])
    })

    it('unsubscribes the contact only at the address the link was sent to', async () => {
      const id = await contactRequest()
      expect(await repository.unsubscribeContact(id, 'old@example.com', 5)).toBe(false)
      expect(await repository.unsubscribeContact(id, 'casey@example.com', 5)).toBe(true)
      expect(await repository.unsubscribeContact(id, 'casey@example.com', 9)).toBe(true)
      expect((await repository.getRequest(id))?.contactUnsubscribedAt).toBe(5)
    })

    it('clears the unsubscribe when the contact’s address changes, and only then', async () => {
      const id = await contactRequest()
      await repository.unsubscribeContact(id, 'casey@example.com', 5)
      await repository.updateRequest(id, { contact: { name: 'Casey C.', email: 'casey@example.com' } })
      expect((await repository.getRequest(id))?.contactUnsubscribedAt).toBe(5)
      await repository.updateRequest(id, { contact: { name: 'Casey C.', email: 'new@example.com' } })
      expect(await repository.getRequest(id)).toMatchObject({ contact: { name: 'Casey C.', email: 'new@example.com' } })
      expect((await repository.getRequest(id))?.contactUnsubscribedAt).toBeUndefined()
    })
  })

  describe('orders that arrive by email', () => {
    const order = (id: string, messageId: string, receivedAt: number) => ({
      id,
      messageId,
      vendor: 'bambu-lab' as const,
      currency: 'GBP' as const,
      lines: [{ product: 'PLA Basic', colour: { name: 'Gray', code: '10103' }, quantity: 2 }],
      receivedAt,
    })

    it('keeps each order once per message, newest first, without its message ID', async () => {
      expect(await repository.receivePendingOrder(order('o1', 'm1', 1))).toBe(true)
      expect(await repository.receivePendingOrder(order('o2', 'm2', 2))).toBe(true)
      expect(await repository.receivePendingOrder(order('o3', 'm1', 3))).toBe(false)

      const { messageId: _messageId, ...listed } = order('o2', 'm2', 2)
      expect(await repository.listPendingOrders(0)).toEqual([listed, expect.objectContaining({ id: 'o1' })])
    })

    it('resolves an order for one caller only, with its restock', async () => {
      await stock(repository, 'consumables', [ipa])
      await repository.receivePendingOrder(order('o1', 'm1', 1))

      expect(await repository.pendingOrder('o1', 0)).toEqual(expect.objectContaining({ id: 'o1' }))
      expect(await repository.resolvePendingOrder('o1', 0, 10, [usageEvent({ id: 'first' })])).toBe(true)
      expect(await repository.resolvePendingOrder('o1', 0, 11, [usageEvent({ id: 'second' })])).toBe(false)

      expect((await repository.listUsage({})).map(({ id }) => id)).toEqual(['first'])
      expect(await repository.pendingOrder('o1', 0)).toBeUndefined()
      expect(await repository.listPendingOrders(0)).toEqual([])
    })

    it('leaves an order waiting when its restock cannot be recorded', async () => {
      await stock(repository, 'consumables', [ipa])
      await repository.receivePendingOrder(order('o1', 'm1', 1))

      // Two events with one ID fail on the second insert, after the order was already marked resolved.
      await expect(repository.resolvePendingOrder('o1', 0, 10, [usageEvent({ id: 'same' }), usageEvent({ id: 'same' })])).rejects.toThrow()

      expect(await repository.listUsage({})).toEqual([])
      expect(await repository.listPendingOrders(0)).toEqual([expect.objectContaining({ id: 'o1' })])
    })

    it('keeps a resolved order only as its message ID, so the same message is not received again', async () => {
      await repository.receivePendingOrder(order('o1', 'm1', 1))
      await repository.resolvePendingOrder('o1', 0, 10)

      expect(await repository.database.select().from(pendingOrders).where(eq(pendingOrders.messageId, 'm1')).all()).toEqual([
        expect.objectContaining({ id: 'o1', messageId: 'm1', currency: null, linesJson: '[]', resolvedAt: 10 }),
      ])
      expect(await repository.receivePendingOrder(order('o2', 'm1', 2))).toBe(false)
    })

    it('neither lists nor resolves an expired order, and prunes it resolved or not', async () => {
      await repository.receivePendingOrder(order('old', 'm1', 1))
      await repository.receivePendingOrder(order('done', 'm2', 1))
      await repository.resolvePendingOrder('done', 0, 2)
      await repository.receivePendingOrder(order('new', 'm3', 5))

      expect((await repository.listPendingOrders(1)).map(({ id }) => id)).toEqual(['new'])
      expect(await repository.pendingOrder('old', 1)).toBeUndefined()
      expect(await repository.resolvePendingOrder('old', 1, 6)).toBe(false)
      expect(await repository.prunePendingOrders(1)).toBe(2)
      expect((await repository.listPendingOrders(0)).map(({ id }) => id)).toEqual(['new'])
      expect(await repository.receivePendingOrder(order('again', 'm2', 6))).toBe(true)
    })

    it('keeps each workspace to its own orders', async () => {
      const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      await repository.receivePendingOrder(order('o1', 'm1', 1))

      expect(await other.receivePendingOrder(order('o1', 'm1', 1))).toBe(true)
      expect(await other.resolvePendingOrder('o1', 0, 2)).toBe(true)
      expect(await other.prunePendingOrders(10)).toBe(1)
      expect((await repository.listPendingOrders(0)).map(({ id }) => id)).toEqual(['o1'])
    })
  })

  describe('models visitors upload to a public form', () => {
    const upload = (id: string, bytes = 100, createdAt = 0, client = `visitor-${id}`) => ({
      id,
      fileName: `${id}.stl`,
      client,
      bytes,
      createdAt,
      expiresAt: createdAt + 100,
    })
    const stored = ({ id, fileName, bytes, createdAt, expiresAt }: ReturnType<typeof upload>) => ({
      id,
      fileName,
      bytes,
      createdAt,
      expiresAt,
    })
    const roomy = { uploads: 5, bytes: 1_000, perClient: 5 }
    const measurement = { dimensions: { widthMm: 10, depthMm: 20, heightMm: 30 }, volumeMm3: 6_000 }

    it('holds a workspace to its count and size of unexpired uploads', async () => {
      const limits = { uploads: 2, bytes: 250, perClient: 5 }
      expect(await repository.reserveGuestUpload(upload('a'), limits)).toBe('reserved')
      expect(await repository.reserveGuestUpload(upload('b', 200), limits)).toBe('workspaceFull')
      expect(await repository.reserveGuestUpload(upload('b'), limits)).toBe('reserved')
      expect(await repository.reserveGuestUpload(upload('c'), limits)).toBe('workspaceFull')
      // Expired uploads stop counting before the sweep removes them.
      expect(await repository.reserveGuestUpload(upload('c', 100, 100), limits)).toBe('reserved')
    })

    it('holds one visitor to its share of the workspace uploads', async () => {
      const limits = { uploads: 5, bytes: 1_000, perClient: 2 }
      expect(await repository.reserveGuestUpload(upload('a', 100, 0, 'x'), limits)).toBe('reserved')
      expect(await repository.reserveGuestUpload(upload('b', 100, 0, 'x'), limits)).toBe('reserved')
      expect(await repository.reserveGuestUpload(upload('c', 100, 0, 'x'), limits)).toBe('clientFull')
      expect(await repository.reserveGuestUpload(upload('c', 100, 0, 'y'), limits)).toBe('reserved')
      expect(await repository.reserveGuestUpload(upload('d', 100, 100, 'x'), limits)).toBe('reserved')
    })

    it('holds the cap when uploads start at the same moment', async () => {
      const results = await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map((id) => repository.reserveGuestUpload(upload(id), { uploads: 3, bytes: 1_000, perClient: 5 })),
      )
      expect(results.filter((result) => result === 'reserved')).toHaveLength(3)
    })

    it('measures an upload until it expires, then removes it with the sweep', async () => {
      await repository.reserveGuestUpload(upload('a'), roomy)
      await repository.reserveGuestUpload(upload('late', 100, 50), roomy)

      expect(await repository.guestUpload('a', 10)).toEqual(stored(upload('a')))
      expect(await repository.measureGuestUpload('a', measurement, 10, 200)).toBe(true)
      expect(await repository.guestUpload('a', 150)).toEqual({ ...stored(upload('a')), expiresAt: 200, measurement })
      expect(await repository.guestUpload('a', 200)).toBeUndefined()
      expect(await repository.measureGuestUpload('a', measurement, 200, 400)).toBe(false)

      expect((await repository.expireGuestUploads(200)).toSorted()).toEqual(['a', 'late'])
    })

    it('gives an upload still arriving more time, never less, and leaves a measured one its own expiry', async () => {
      await repository.reserveGuestUpload(upload('arriving'), roomy)
      await repository.reserveGuestUpload(upload('measured'), roomy)
      await repository.measureGuestUpload('measured', measurement, 10, 150)

      expect(await repository.keepGuestUploadAlive('arriving', 50, 300)).toBe(true)
      expect(await repository.keepGuestUploadAlive('arriving', 60, 250)).toBe(true)
      expect(await repository.keepGuestUploadAlive('measured', 50, 300)).toBe(true)
      expect(await repository.guestUpload('arriving', 200)).toEqual({ ...stored(upload('arriving')), expiresAt: 300 })
      expect(await repository.guestUpload('measured', 200)).toBeUndefined()
      expect(await repository.keepGuestUploadAlive('measured', 200, 500)).toBe(false)
      expect(await repository.keepGuestUploadAlive('missing', 0, 500)).toBe(false)
    })

    it('keeps each workspace to its own uploads', async () => {
      const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      await repository.reserveGuestUpload(upload('a'), { uploads: 1, bytes: 1_000, perClient: 1 })

      expect(await other.reserveGuestUpload(upload('b', 100, 0, 'visitor-a'), { uploads: 1, bytes: 1_000, perClient: 1 })).toBe('reserved')
      expect(await other.guestUpload('a', 0)).toBeUndefined()
      expect(await other.measureGuestUpload('a', measurement, 0, 500)).toBe(false)
      expect(await other.keepGuestUploadAlive('a', 0, 500)).toBe(false)
      await other.removeGuestUpload('a')
      expect(await other.expireGuestUploads(1_000)).toEqual(['b'])
      expect(await repository.guestUpload('a', 0)).toEqual(stored(upload('a')))
    })
  })

  describe('requests visitors send through a public form', () => {
    const DAY = 24 * 60 * 60 * 1000
    // Requests are stamped with the clock, so the day's limit counts back from now.
    const now = Date.now()
    let tokens = 0
    const contact = (email: string) => ({ name: 'Visitor', email })
    const linked = (email: string, quote?: { total: number }) => ({
      name: 'Bracket',
      quantity: 2,
      ownerUserId: null,
      contact: contact(email),
      sourceUrl: 'https://models.example/bracket',
      requestedPrintType: 'filament' as const,
      publicIntake: {
        confirmationTokenHash: `hash-${email}-${tokens++}`,
        ...(quote && {
          quote: {
            currency: 'USD' as const,
            perCopy: quote.total / 2,
            total: quote.total,
            minimumApplied: false,
            quantity: 2,
            source: 'geometry' as const,
          },
        }),
      },
    })
    const measured = { dimensions: { widthMm: 10, depthMm: 20, heightMm: 30 }, volumeMm3: 6_000 }
    async function guestOperation(uploadId: string, email: string, { measure = true } = {}) {
      await repository.reserveGuestUpload(
        { id: uploadId, fileName: `${uploadId}.stl`, client: 'visitor', bytes: 100, createdAt: 0, expiresAt: 100 },
        { uploads: 50, bytes: 100_000, perClient: 50 },
      )
      if (measure) await repository.measureGuestUpload(uploadId, measured, 1, 1_000)
      return {
        kind: 'guestUpload' as const,
        uploadId,
        requestId: `request-${uploadId}`,
        partPath: `parts/${uploadId}`,
        destinationPath: `assets/${uploadId}.stl`,
        request: {
          name: uploadId,
          fileName: `${uploadId}.stl`,
          quantity: 1,
          ownerUserId: null,
          contact: contact(email),
          requestedPrintType: 'filament' as const,
          publicIntake: { confirmationTokenHash: `hash-${uploadId}` },
        },
      }
    }

    it('stores a public request with its contact, its quote, and its confirmation pending', async () => {
      const created = await repository.createPublicRequest(linked('ada@example.com', { total: 12 }), now, 5)

      expect(created).toEqual({ status: 'created', id: expect.any(String) })
      expect(await repository.getRequest((created as { id: string }).id)).toMatchObject({
        intake: 'public_form',
        contact: { name: 'Visitor', email: 'ada@example.com' },
        contactConfirmed: false,
        quote: { currency: 'USD', total: 12, perCopy: 6, quantity: 2, minimumApplied: false },
      })
    })

    it('refuses a second open request from an address until it confirms, then takes each request with a link of its own', async () => {
      const first = linked('ada@example.com')
      await repository.createPublicRequest(first, now, 5)

      expect(await repository.createPublicRequest(linked('ada@example.com'), now, 5)).toEqual({ status: 'unconfirmed' })
      expect(await repository.createPublicRequest(linked('grace@example.com'), now, 5)).toMatchObject({ status: 'created' })
      expect(await repository.requestForConfirmationToken(first.publicIntake.confirmationTokenHash)).toBeDefined()
      const created = await repository.requestForConfirmationToken(first.publicIntake.confirmationTokenHash)
      expect(await repository.confirmPublicRequest(first.publicIntake.confirmationTokenHash, now)).toBe(created?.requestId)
      expect(await repository.confirmPublicRequest(first.publicIntake.confirmationTokenHash, now)).toBeUndefined()
      expect(await repository.requestForConfirmationToken(first.publicIntake.confirmationTokenHash)).toBeUndefined()
      const next = linked('ada@example.com')
      const again = await repository.createPublicRequest(next, now, 5)
      // Confirming lifts the hold, never the next request's own confirmation: anyone can type a confirmed address.
      expect(await repository.getRequest((again as { id: string }).id)).toMatchObject({ contactConfirmed: false })
      expect(await repository.requestForConfirmationToken(next.publicIntake.confirmationTokenHash)).toMatchObject({
        requestId: (again as { id: string }).id,
      })
      // A confirmed address waits on each new link too, so knowing it lets nobody mail its inbox more than once a click.
      expect(await repository.createPublicRequest(linked('ada@example.com'), now, 5)).toEqual({ status: 'unconfirmed' })
    })

    it('lets an address send again once its request can no longer be confirmed', async () => {
      const created = await repository.createPublicRequest(linked('ada@example.com'), now, 5)
      await repository.forgetPublicConfirmation((created as { id: string }).id)

      expect(await repository.createPublicRequest(linked('ada@example.com'), now, 5)).toMatchObject({ status: 'created' })
      expect(await repository.getRequest((created as { id: string }).id)).toMatchObject({ contactConfirmed: false })
    })

    it('lets an address send again once its unconfirmed request is archived', async () => {
      const created = await repository.createPublicRequest(linked('ada@example.com'), now, 5)
      await repository.setRequestsArchived([(created as { id: string }).id], now)

      expect(await repository.createPublicRequest(linked('ada@example.com'), now, 5)).toMatchObject({ status: 'created' })
    })

    it('holds the workspace to its daily limit of public requests over the last 24 hours', async () => {
      await repository.createRequest({ name: 'Member', fileName: 'm.stl', filePath: 'm.stl', quantity: 1, ownerUserId: 'maker' })
      const older = await repository.createPublicRequest(linked('a@example.com'), now, 2)
      await repository.database
        .update(requests)
        .set({ createdAt: now - 10 })
        .where(eq(requests.id, (older as { id: string }).id))
        .run()
      await repository.createPublicRequest(linked('b@example.com'), now, 2)

      expect(await repository.createPublicRequest(linked('c@example.com'), now, 2)).toEqual({ status: 'dailyLimit' })
      expect(await repository.publicAdmission('c@example.com', now, 2)).toEqual({ status: 'dailyLimit' })
      // The oldest leaves the count a day after it came in.
      expect(await repository.publicAdmission('c@example.com', now - 10 + DAY - 1, 2)).toEqual({ status: 'dailyLimit' })
      expect(await repository.createPublicRequest(linked('c@example.com'), now - 10 + DAY, 2)).toMatchObject({ status: 'created' })
    })

    it('holds the daily limit and the confirmation rule when submissions arrive at the same moment', async () => {
      const limited = await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map((name) => repository.createPublicRequest(linked(`${name}@example.com`), now, 3)),
      )
      expect(limited.filter(({ status }) => status === 'created')).toHaveLength(3)

      const same = await Promise.all([0, 1, 2].map(() => repository.createPublicRequest(linked('same@example.com'), now, 50)))
      expect(same.map(({ status }) => status).toSorted()).toEqual(['created', 'unconfirmed', 'unconfirmed'])
    })

    it('journals a measured guest upload as a request in one step, counting it before the request exists', async () => {
      const payload = await guestOperation('upload-a', 'ada@example.com')

      expect(await repository.beginGuestUploadOperation('op-a', payload, 10, 5)).toEqual({ status: 'begun' })
      // The upload left the guest uploads, so the expiry sweep no longer deletes its file.
      expect(await repository.guestUpload('upload-a', 10)).toBeUndefined()
      expect(await repository.publicAdmission('ada@example.com', 10, 5)).toEqual({ status: 'unconfirmed' })
      expect(await repository.publicAdmission('grace@example.com', 10, 1)).toEqual({ status: 'dailyLimit' })

      expect(await repository.completeGuestUploadOperation('op-a')).toBe('request-upload-a')
      expect(await repository.completeGuestUploadOperation('op-a')).toBe('request-upload-a')
      await repository.finishOperation('op-a')
      expect(await repository.listOperations()).toEqual([])
      expect(await repository.getRequest('request-upload-a')).toMatchObject({
        filePath: 'assets/upload-a.stl',
        intake: 'public_form',
        contactConfirmed: false,
      })
      expect(await repository.requestForConfirmationToken('hash-upload-a')).toMatchObject({ requestId: 'request-upload-a' })
    })

    it('stores a replayed guest upload without its token, so it holds its address no longer', async () => {
      await repository.beginGuestUploadOperation('op-a', await guestOperation('upload-a', 'ada@example.com'), 10, 5)

      expect(await repository.completeGuestUploadOperation('op-a', { forgetConfirmation: true })).toBe('request-upload-a')
      await repository.finishOperation('op-a')
      expect(await repository.requestForConfirmationToken('hash-upload-a')).toBeUndefined()
      expect(await repository.publicAdmission('ada@example.com', 10, 5)).toEqual({ status: 'admitted' })
    })

    it('refuses to journal an upload that is unmeasured, expired, or already taken, and one over the limits', async () => {
      const unmeasured = await guestOperation('unmeasured', 'a@example.com', { measure: false })
      const measuredUpload = await guestOperation('measured', 'b@example.com')

      expect(await repository.beginGuestUploadOperation('op-1', unmeasured, 10, 5)).toEqual({ status: 'expired' })
      expect(await repository.beginGuestUploadOperation('op-2', measuredUpload, 1_000, 5)).toEqual({ status: 'expired' })
      expect(await repository.beginGuestUploadOperation('op-3', measuredUpload, 10, 0)).toEqual({ status: 'dailyLimit' })
      await repository.createPublicRequest(linked('b@example.com'), now, 5)
      expect(await repository.beginGuestUploadOperation('op-4', measuredUpload, 10, 5)).toEqual({ status: 'unconfirmed' })
      expect(await repository.guestUpload('measured', 10)).toMatchObject({ measurement: measured })
      expect(
        await repository.beginGuestUploadOperation(
          'op-5',
          { ...measuredUpload, request: { ...measuredUpload.request, contact: contact('c@example.com') } },
          10,
          5,
        ),
      ).toEqual({ status: 'begun' })
      expect(
        await repository.beginGuestUploadOperation(
          'op-6',
          { ...measuredUpload, request: { ...measuredUpload.request, contact: contact('d@example.com') } },
          10,
          5,
        ),
      ).toEqual({ status: 'expired' })
      expect((await repository.listOperations()).map(({ id }) => id)).toEqual(['op-5'])
    })

    it('keeps each workspace to its own public requests, limits, and confirmations', async () => {
      const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      const mine = linked('ada@example.com')
      await repository.createPublicRequest(mine, now, 1)

      expect(
        await other.createPublicRequest({ ...linked('ada@example.com'), publicIntake: { confirmationTokenHash: 'other-hash' } }, now, 1),
      ).toMatchObject({ status: 'created' })
      expect(await other.confirmPublicRequest(mine.publicIntake.confirmationTokenHash, now)).toBeUndefined()
      expect(await repository.publicAdmission('grace@example.com', now, 1)).toEqual({ status: 'dailyLimit' })
      expect(await repository.requestForConfirmationToken('other-hash')).toMatchObject({ workspace: { name: 'Second farm' } })
    })
  })

  it('records the spool the bridge added to Spoolman', async () => {
    await repository.connectSpoolman('hash', 1)
    await repository.queueSpoolmanRestocks([{ id: 'r1', filamentId: 10, status: 'queued', createdAt: 1, updatedAt: 1 }], 10)
    expect(await repository.settleSpoolmanRestock({ id: 'r1', spoolId: 7 }, 2)).toBe(true)
    expect(await repository.listSpoolmanRestocks()).toEqual([
      { id: 'r1', filamentId: 10, status: 'created', spoolId: 7, createdAt: 1, updatedAt: 2 },
    ])
  })

  it('never settles a spool to add to Spoolman twice', async () => {
    await repository.connectSpoolman('hash', 1)
    await repository.queueSpoolmanRestocks([{ id: 'r1', filamentId: 10, status: 'queued', createdAt: 1, updatedAt: 1 }], 10)
    await repository.settleSpoolmanRestock({ id: 'r1', spoolId: 7 }, 2)
    expect(await repository.settleSpoolmanRestock({ id: 'r1', error: 'late' }, 3)).toBe(false)
  })

  it('removes a spool waiting to be added to Spoolman', async () => {
    await repository.connectSpoolman('hash', 1)
    await repository.queueSpoolmanRestocks([{ id: 'r1', filamentId: 10, status: 'queued', createdAt: 1, updatedAt: 1 }], 10)
    expect(await repository.deleteSpoolmanRestock('r1')).toBe(true)
    expect(await repository.listSpoolmanRestocks()).toEqual([])
  })

  it('keeps what a print used per Spoolman spool', async () => {
    await repository.insertPrintJob({ id: 'job', printerName: 'X1C', outcome: 'finished', personal: false, receivedAt: 1 })
    const [job] = await repository.listPrintJobs()
    await repository.updatePrintJob(job.id, { filamentUsage: [{ spoolId: 3, grams: 12.5 }] })
    expect((await repository.listPrintJobs())[0].filamentUsage).toEqual([{ spoolId: 3, grams: 12.5 }])
  })

  it('leaves the fields a print update does not name', async () => {
    await repository.insertPrintJob({
      id: 'job',
      printerName: 'X1C',
      outcome: 'finished',
      personal: false,
      transactionId: 't1',
      receivedAt: 1,
    })
    await repository.updatePrintJob('job', { filamentUsage: [{ spoolId: 3, grams: 12.5 }] })
    expect((await repository.listPrintJobs())[0].transactionId).toBe('t1')
  })

  it('finds the workspace of a Spoolman token only by its hash', async () => {
    await repository.connectSpoolman('hash', 1)
    expect([(await repository.workspaceForSpoolmanToken('hash'))?.id, await repository.workspaceForSpoolmanToken('other')]).toEqual([
      'test-workspace',
      undefined,
    ])
  })

  it('drops a Spoolman link when its filament is deleted', async () => {
    await stock(repository, 'consumables', [{ id: 'pla', kind: 'filament', name: 'PLA', pricePerKg: 20, archived: true }])
    await repository.setSpoolmanLink(10, { consumableId: 'pla' }, 1)
    await repository.deleteInventoryItem('consumables', 'pla', () => undefined)
    expect(await repository.listSpoolmanLinks()).toEqual([])
  })

  it('checks whether the workspace has requests', async () => {
    expect(await repository.hasRequests()).toBe(false)
    await repository.createRequest({
      name: 'Model',
      fileName: 'model.stl',
      filePath: 'todo/model.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    expect(await repository.hasRequests()).toBe(true)
  })

  it('numbers requests one after another', async () => {
    const model = { name: 'Model', fileName: 'model.stl', filePath: 'todo/model.stl', quantity: 1, ownerUserId: 'maker' }
    const first = await repository.createRequest(model)
    const second = await repository.createRequest(model)

    expect([(await repository.getRequest(first))?.number, (await repository.getRequest(second))?.number]).toEqual([1, 2])
  })

  it('numbers concurrently created requests apart', async () => {
    const model = { name: 'Model', fileName: 'model.stl', filePath: 'todo/model.stl', quantity: 1, ownerUserId: 'maker' }
    await Promise.all([repository.createRequest(model), repository.createRequest(model), repository.createRequest(model)])

    expect((await repository.listRequests()).map(({ number }) => number).sort((left, right) => left - right)).toEqual([1, 2, 3])
  })

  it('never reuses the number of a deleted request', async () => {
    const model = { name: 'Model', fileName: 'model.stl', filePath: 'todo/model.stl', quantity: 1, ownerUserId: 'maker' }
    await repository.createRequest(model)
    await repository.deleteRequest(await repository.createRequest(model))

    expect((await repository.getRequest(await repository.createRequest(model)))?.number).toBe(3)
  })

  it('numbers requests that were stored without one before the next request', async () => {
    const model = { name: 'Model', fileName: 'model.stl', filePath: 'todo/model.stl', quantity: 1, ownerUserId: 'maker' }
    const first = await repository.createRequest(model)
    const unnumbered = await repository.createRequest(model)
    await repository.database.update(requests).set({ number: null }).where(eq(requests.id, unnumbered)).run()
    const next = await repository.createRequest(model)

    expect(await Promise.all([first, unnumbered, next].map(async (id) => (await repository.getRequest(id))?.number))).toEqual([1, 3, 4])
  })

  it("numbers each workspace's requests on their own", async () => {
    const model = { name: 'Model', fileName: 'model.stl', filePath: 'todo/model.stl', quantity: 1, ownerUserId: 'maker' }
    await repository.createRequest(model)
    const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)

    expect((await other.getRequest(await other.createRequest(model)))?.number).toBe(1)
  })

  it('persists requests and tracks copy quantities transactionally', async () => {
    await stock(repository, 'printers', [
      { id: 'printer-id', name: 'Saturn', printType: 'resin' },
      { id: 'next-printer', name: 'Mars', printType: 'resin' },
    ])
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 3,
      ownerUserId: 'maker',
      notes: 'PETG',
      sourceUrl: 'https://example.com/bracket',
      printerId: 'printer-id',
    })
    expect(await repository.getRequest(id)).toMatchObject({
      counts: { todo: 3, up_next: 0, in_progress: 0, done: 0 },
      sourceUrl: 'https://example.com/bracket',
      requestedPrintType: undefined,
      printerId: 'printer-id',
    })

    await repository.updateRequest(id, { printerId: 'next-printer' })
    expect(await repository.getRequest(id)).toMatchObject({ printerId: 'next-printer' })

    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 2, filePath: 'todo/bracket.stl', order: 4 })
    expect(await repository.getRequest(id)).toMatchObject({
      counts: { todo: 1, in_progress: 2, done: 0 },
      orders: { in_progress: undefined },
    })
    await expect(repository.moveCopies({ id, from: 'todo', to: 'done', count: 2, filePath: 'todo/bracket.stl' })).rejects.toMatchObject({
      status: 409,
    })
    expect((await repository.getRequest(id))?.counts).toEqual({ todo: 1, up_next: 0, in_progress: 2, post_processing: 0, done: 0 })
  })

  it('persists linked requests without asset generation jobs', async () => {
    const id = await repository.createRequest({
      name: 'MakerWorld bookmark',
      quantity: 1,
      ownerUserId: 'maker',
      sourceUrl: 'https://makerworld.com/models/bookmark',
      sourceImageUrl: 'https://makerworld.bblmw.com/bookmark.png',
      requestedPrintType: 'filament',
    })

    expect(await repository.getRequest(id)).toMatchObject({
      fileName: undefined,
      filePath: undefined,
      sourceUrl: 'https://makerworld.com/models/bookmark',
      sourceImageUrl: 'https://makerworld.bblmw.com/bookmark.png',
    })
    expect(await repository.assetGenerationJobs(id)).toEqual([])
  })

  it('compare-and-swaps a request asset path', async () => {
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })

    expect(await repository.updateRequestFilePath(id, 'done/bracket.stl', 'models/bracket.stl')).toBe(false)
    expect(await repository.updateRequestFilePath(id, 'todo/bracket.stl', 'models/bracket.stl')).toBe(true)
    expect((await repository.getRequest(id))?.filePath).toBe('models/bracket.stl')
  })

  it('tracks estimate geometry, thumbnail, and preview generation as durable stages', async () => {
    const id = await repository.createRequest({
      name: 'Stages',
      fileName: 'stages.stl',
      filePath: 'todo/stages.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    expect(await repository.assetGenerationJobs(id)).toEqual([
      expect.objectContaining({ stage: 'geometry', status: 'pending' }),
      expect.objectContaining({ stage: 'preview', status: 'pending' }),
      expect.objectContaining({ stage: 'thumbnail', status: 'pending' }),
    ])
    await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
    await repository.finishAssetGeneration(id, 'geometry', { status: 'ready' })
    await repository.finishAssetGeneration(id, 'thumbnail', { status: 'ready', path: 'thumbnails/stages.png' })
    await repository.finishAssetGeneration(id, 'preview', { status: 'skipped' })
    expect(await repository.assetGenerationJobs(id)).toEqual([
      expect.objectContaining({ stage: 'geometry', status: 'ready' }),
      expect.objectContaining({ stage: 'preview', status: 'skipped' }),
      expect.objectContaining({ stage: 'thumbnail', status: 'ready' }),
    ])
    expect(await repository.requestsNeedingAssets()).toEqual([])
  })

  it('stores the mesh of a STEP model', async () => {
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.step',
      filePath: 'todo/bracket.step',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.setModelDimensions(id, { widthMm: 20, depthMm: 20, heightMm: 20 }, 7000, 2400)
    await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
    await repository.finishAssetGeneration(id, 'geometry', { status: 'ready', path: 'meshes/bracket.stl' })
    expect((await repository.getRequest(id))?.meshPath).toBe('meshes/bracket.stl')
  })

  it('records a stage only while it runs, so a pass over a replaced model records nothing for the new one', async () => {
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.step',
      filePath: 'todo/bracket.step',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.startAssetGeneration(id, ['geometry'])
    await repository.requeueAssetGeneration(id, ['geometry'])
    expect(await repository.finishAssetGeneration(id, 'geometry', { status: 'ready', path: 'meshes/old.stl' })).toBe(false)

    expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'geometry', status: 'pending' }))
    expect((await repository.getRequest(id))?.meshPath).toBeUndefined()
  })

  it('records nothing of a pass over a model file the request no longer holds, and leaves its stage to the pass for the new one', async () => {
    // Another print that still holds the old file's name, so a check that read it would let the stale pass through.
    await repository.createRequest({ name: 'Other', fileName: 'part.step', filePath: 'todo/part.step', quantity: 1, ownerUserId: 'maker' })
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'part.stp',
      filePath: 'todo/part.stp',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
    // A pass that read `part.step` before `part.stp` replaced it, whose mesh key the two share.
    await repository.setModelDimensions(id, { widthMm: 20, depthMm: 20, heightMm: 20 }, 7000, 2400, ['thumbnail'], 'todo/part.step')
    const staleRecorded = await repository.finishAssetGeneration(
      id,
      'geometry',
      { status: 'ready', path: 'meshes/part.stl' },
      'todo/part.step',
    )
    const stale = await repository.getRequest(id)
    await repository.setModelDimensions(id, { widthMm: 40, depthMm: 40, heightMm: 15 }, 9000, 3000, ['thumbnail'], 'todo/part.stp')
    const ownRecorded = [
      await repository.finishAssetGeneration(id, 'thumbnail', { status: 'ready', path: 'thumbnails/part.png' }, 'todo/part.stp'),
      await repository.finishAssetGeneration(id, 'geometry', { status: 'ready', path: 'meshes/part.stl' }, 'todo/part.stp'),
    ]

    expect({
      recorded: { stale: staleRecorded, own: ownRecorded },
      stale: { meshPath: stale?.meshPath, modelDimensions: stale?.modelDimensions },
      own: await repository.getRequest(id),
      jobs: (await repository.assetGenerationJobs(id)).map((job) => [job.stage, job.status]),
    }).toEqual({
      recorded: { stale: false, own: [true, true] },
      stale: { meshPath: undefined, modelDimensions: undefined },
      own: expect.objectContaining({
        modelDimensions: { widthMm: 40, depthMm: 40, heightMm: 15 },
        thumbnailPath: 'thumbnails/part.png',
        meshPath: 'meshes/part.stl',
      }),
      jobs: [
        ['geometry', 'ready'],
        ['preview', 'running'],
        ['thumbnail', 'ready'],
      ],
    })
  })

  it('records a pass’s model dimensions only until one of its stages is back to pending', async () => {
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.step',
      filePath: 'todo/bracket.step',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
    await repository.finishAssetGeneration(id, 'thumbnail', { status: 'ready', path: 'thumbnails/bracket.png' })
    await repository.setModelDimensions(id, { widthMm: 20, depthMm: 20, heightMm: 20 }, 7000, 2400, ['geometry', 'thumbnail', 'preview'])
    expect(await repository.getRequest(id)).toMatchObject({
      modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 },
      modelVolumeMm3: 7000,
    })

    await repository.requeueAssetGeneration(id, ['geometry'])
    await repository.setModelDimensions(id, { widthMm: 40, depthMm: 40, heightMm: 15 }, 9000, 3000, ['geometry', 'thumbnail', 'preview'])
    expect(await repository.getRequest(id)).toMatchObject({
      modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 },
      modelVolumeMm3: 7000,
    })
  })

  it('records the model dimensions of a pass whose only stage finished before them', async () => {
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.step',
      filePath: 'todo/bracket.step',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.startAssetGeneration(id, ['thumbnail'])
    await repository.finishAssetGeneration(id, 'thumbnail', { status: 'ready', path: 'thumbnails/bracket.png' })
    await repository.setModelDimensions(id, { widthMm: 20, depthMm: 20, heightMm: 20 }, 7000, 2400, ['thumbnail'])

    expect(await repository.getRequest(id)).toMatchObject({
      modelDimensions: { widthMm: 20, depthMm: 20, heightMm: 20 },
      modelVolumeMm3: 7000,
    })
  })

  it.runIf(backend === 'postgres')(
    'records no dimensions over a replacement that commits while the write waits for its request',
    async () => {
      const id = await repository.createRequest({
        name: 'Bracket',
        fileName: 'bracket.step',
        filePath: 'todo/bracket.step',
        quantity: 1,
        ownerUserId: 'maker',
      })
      await repository.startAssetGeneration(id, ['geometry'])
      const replacing = postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined })
      const watching = postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined })
      try {
        let commit!: () => void
        const committing = new Promise<void>((resolve) => (commit = resolve))
        let cleared!: () => void
        const replaced = new Promise<void>((resolve) => (cleared = resolve))
        // A replacement clears the request, then sends its stages back to pending, in one transaction, as attaching does.
        const replacement = replacing.begin(async (tx) => {
          await tx`UPDATE requests SET model_width_mm = NULL, updated_at = updated_at WHERE id = ${id}`
          await tx`UPDATE asset_generation_jobs SET status = 'pending' WHERE request_id = ${id}`
          cleared()
          await committing
        })
        await replaced

        const writing = repository.setModelDimensions(id, { widthMm: 20, depthMm: 20, heightMm: 20 }, 7000, 2400, ['geometry'])
        await vi.waitFor(async () => {
          const [waiting] = await watching`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`
          expect(waiting.n).toBeGreaterThan(0)
        })
        commit()
        await replacement
        await writing

        expect((await repository.getRequest(id))?.modelDimensions).toBeUndefined()
      } finally {
        await replacing.end()
        await watching.end()
      }
    },
  )

  describe.runIf(backend === 'postgres')('a stage write that lands while a model is attached', () => {
    /** Pauses a real attach between its request write and its stage write, starts `write` until it waits, then lets both finish. */
    async function writeDuringAttach(write: (id: string) => Promise<unknown>) {
      const id = await repository.createRequest({
        name: 'Bracket',
        fileName: 'bracket.stl',
        filePath: 'todo/bracket.stl',
        quantity: 1,
        ownerUserId: 'owner',
      })
      await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
      const profiles = { machine: '{}', process: '{}', filament: '{}' }
      await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'PLA', engine: 'orcaslicer', profiles, digest: 'd' }])
      await repository.database.run(drizzleSql`
        INSERT INTO estimate_jobs (workspace_id, id, request_id, preset_id, preset_digest, model_path, status, attempts, claimed_at, lease_expires_at)
        VALUES ('test-workspace', 'estimate', ${id}, 'pla', 'd', 'todo/bracket.stl', 'claimed', 1, 0, 0)
      `)
      const payload = {
        kind: 'attach' as const,
        uploadId: 'replacement',
        ownerId: 'owner',
        requestId: id,
        partPath: 'uploads/replacement.part',
        destinationPath: 'todo/replacement.stl',
        fileName: 'replacement.stl',
        replaced: [{ originalPath: 'todo/bracket.stl', trashPath: 'trash/replacement/todo/bracket.stl' }],
      }
      await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
      await repository.beginUploadOperation('replacement', payload)
      // A replacing attach drops the request's estimate between writing the request and its stages, so holding the
      // estimate's row pauses it there, still holding the request's row.
      const blocker = postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined })
      let attaching: Promise<unknown> | undefined
      let writing: Promise<unknown> | undefined
      try {
        await blocker.begin(async (sql) => {
          await sql`SELECT id FROM estimate_jobs WHERE request_id = ${id} FOR UPDATE`
          attaching = repository.completeAttachOperation('replacement', payload)
          await waitForLockWaiters(1)
          writing = write(id)
          await waitForLockWaiters(2)
        })
        await Promise.all([attaching, writing])
      } finally {
        await blocker.end()
      }
      return id
    }

    async function stages(id: string) {
      return (await repository.assetGenerationJobs(id)).map(({ stage, status }) => ({ stage, status }))
    }

    const pending = [
      { stage: 'geometry', status: 'pending' },
      { stage: 'preview', status: 'pending' },
      { stage: 'thumbnail', status: 'pending' },
    ]

    it.each([
      ['naming the model it read', 'todo/bracket.stl'],
      ['naming no model', undefined],
    ])('records nothing from a pass over the replaced model %s', async (_, sourcePath) => {
      const id = await writeDuringAttach((requestId) =>
        repository.finishAssetGeneration(requestId, 'thumbnail', { status: 'ready', path: 'thumbnails/bracket.png' }, sourcePath),
      )

      expect(await repository.getRequest(id)).toMatchObject({ filePath: 'todo/replacement.stl', thumbnailPath: undefined })
      expect(await stages(id)).toEqual(pending)
    })

    it('requeues a retried stage beside the attach', async () => {
      const id = await writeDuringAttach((requestId) => repository.requeueAssetGeneration(requestId, ['thumbnail']))

      expect(await repository.getRequest(id)).toMatchObject({ filePath: 'todo/replacement.stl' })
      expect(await stages(id)).toEqual(pending)
    })
  })

  it('requeues failed stages by failure kind, not by their error text', async () => {
    const id = await repository.createRequest({
      name: 'Failures',
      fileName: 'failures.stl',
      filePath: 'todo/failures.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
    await repository.finishAssetGeneration(id, 'geometry', { status: 'failed', error: 'storage busy', failureKind: 'storage' })
    await repository.finishAssetGeneration(id, 'thumbnail', {
      status: 'failed',
      error: 'Storage kept failing: storage busy',
      failureKind: 'permanent',
    })
    await repository.finishAssetGeneration(id, 'preview', { status: 'failed', error: 'asset missing', failureKind: 'permanent' })
    await repository.requeueStorageFailedAssetGeneration()
    expect((await repository.assetGenerationJobs(id)).map(({ stage, status, failureKind }) => ({ stage, status, failureKind }))).toEqual([
      { stage: 'geometry', status: 'pending', failureKind: undefined },
      { stage: 'preview', status: 'failed', failureKind: 'permanent' },
      { stage: 'thumbnail', status: 'failed', failureKind: 'permanent' },
    ])
  })

  it('lists storage-failed requests oldest failure first, up to the limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const failed: string[] = []
    try {
      for (const name of ['First', 'Second', 'Third']) {
        const id = await repository.createRequest({
          name,
          fileName: `${name}.stl`,
          filePath: `todo/${name}.stl`,
          quantity: 1,
          ownerUserId: 'maker',
        })
        await repository.startAssetGeneration(id, ['thumbnail'])
        vi.advanceTimersByTime(1_000)
        await repository.finishAssetGeneration(id, 'thumbnail', { status: 'failed', error: 'storage busy', failureKind: 'storage' })
        failed.push(id)
      }
    } finally {
      vi.useRealTimers()
    }
    expect(await repository.storageFailedAssetGeneration(2)).toEqual(
      failed.slice(0, 2).map((requestId) => ({ requestId, stages: ['thumbnail'] })),
    )
  })

  describe('after storage failures', () => {
    type Required = Partial<Record<AssetGenerationStage, number | null>>
    beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
    afterEach(() => void vi.useRealTimers())

    /** A print whose given stages failed on storage: with the bytes a full allowance refused, or null for a storage fault. */
    async function failed(fileName: string, required: Required) {
      const id = await repository.createRequest({
        name: fileName,
        fileName,
        filePath: `todo/${fileName}`,
        quantity: 1,
        ownerUserId: 'maker',
      })
      await fail(id, required)
      return id
    }

    async function fail(id: string, required: Required) {
      const stages = Object.keys(required) as AssetGenerationStage[]
      vi.advanceTimersByTime(1_000)
      await repository.startAssetGeneration(id, stages)
      for (const stage of stages) {
        const requiredBytes = required[stage] ?? undefined
        await repository.finishAssetGeneration(id, stage, { status: 'failed', error: 'full', failureKind: 'storage', requiredBytes })
      }
    }

    it('requeues only the given stages of the given prints', async () => {
      const kept = await failed('Kept.stl', { thumbnail: null })
      const requeued = await failed('Requeued.stl', { thumbnail: 10, preview: 20 })

      await repository.requeueStorageFailedAssetGeneration([{ requestId: requeued, stages: ['thumbnail'] }])
      await repository.requeueStorageFailedAssetGeneration([])

      expect(await repository.storageFailedAssetGeneration(10)).toEqual([
        { requestId: kept, stages: ['thumbnail'] },
        { requestId: requeued, stages: ['preview'] },
      ])
    })

    it('makes the refused files that fit in the room, smallest first, whatever the others of their print need', async () => {
      const first = await failed('First.stl', { thumbnail: 100, preview: 900 })
      const second = await failed('Second.stl', { thumbnail: 200 })
      const fault = await failed('Fault.stl', { thumbnail: null })
      const taken = async (room?: number, limit = 10) =>
        (await repository.storageFailedAssetGeneration(limit, room)).map(({ requestId, stages }) => [requestId, ...stages])

      expect(await taken(0)).toEqual([[fault, 'thumbnail']])
      expect(await taken(99)).toEqual([[fault, 'thumbnail']])
      expect(await taken(299)).toEqual([
        [first, 'thumbnail'],
        [fault, 'thumbnail'],
      ])
      expect(await taken(300)).toEqual([
        [first, 'thumbnail'],
        [second, 'thumbnail'],
        [fault, 'thumbnail'],
      ])
      expect(await taken(1_000)).toEqual([
        [first, 'thumbnail', 'preview'],
        [fault, 'thumbnail'],
      ])
      expect(await taken()).toEqual([
        [first, 'thumbnail', 'preview'],
        [second, 'thumbnail'],
        [fault, 'thumbnail'],
      ])
      // Prints that do not fit take no place in the batch from those behind them.
      expect(await taken(0, 1)).toEqual([[fault, 'thumbnail']])
    })

    it('makes a STEP model’s refused files only once all of them fit, since each pass converts the whole model', async () => {
      const step = await failed('Bracket.step', { geometry: 900, thumbnail: 100 })
      const behind = await failed('Behind.stl', { thumbnail: 100 })

      expect(await repository.storageFailedAssetGeneration(10, 999)).toEqual([{ requestId: behind, stages: ['thumbnail'] }])
      expect(await repository.storageFailedAssetGeneration(10, 1_000)).toEqual([{ requestId: step, stages: ['thumbnail', 'geometry'] }])
    })

    it('requeues without a list only the stages no full allowance refused', async () => {
      const id = await failed('Mixed.stl', { geometry: null, thumbnail: 200 })

      await repository.requeueStorageFailedAssetGeneration()

      expect((await repository.assetGenerationJobs(id)).filter(({ status }) => status === 'pending').map(({ stage }) => stage)).toEqual([
        'geometry',
        'preview',
      ])
    })

    async function replaceModel(id: string) {
      const payload = {
        kind: 'attach' as const,
        uploadId: 'smaller',
        ownerId: 'maker',
        requestId: id,
        partPath: 'uploads/smaller.part',
        destinationPath: 'todo/smaller.stl',
        fileName: 'smaller.stl',
        replaced: [{ originalPath: 'todo/Large.stl', trashPath: 'trash/smaller/todo/Large.stl' }],
      }
      await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
      await repository.beginUploadOperation('smaller', payload)
      await repository.completeAttachOperation('smaller', payload)
    }

    it.each([
      ['its sweep', (id: string) => repository.requeueStorageFailedAssetGeneration([{ requestId: id, stages: ['thumbnail'] }])],
      ['a pass that gives it back', (id: string) => repository.requeueAssetGeneration(id, ['thumbnail'])],
      ['a replaced model', replaceModel],
    ])('forgets the size a refused write needed once %s queues its stage again', async (_, requeue) => {
      const id = await failed('Large.stl', { thumbnail: 5_000 })
      await requeue(id)
      await repository.startAssetGeneration(id, ['thumbnail'])

      // A release from before the size was recorded fails the stage without writing it.
      await repository.database
        .update(assetGenerationJobs)
        .set({ status: 'failed', failureKind: 'storage', finishedAt: Date.now() })
        .where(and(eq(assetGenerationJobs.requestId, id), eq(assetGenerationJobs.stage, 'thumbnail')))
        .run()

      expect(await repository.storageFailedAssetGeneration(10, 0)).toEqual([{ requestId: id, stages: ['thumbnail'] }])
    })
  })

  it('pages asset generation candidates by request id', async () => {
    const ids = await Promise.all(
      ['One', 'Two', 'Three'].map(
        async (name) =>
          await repository.createRequest({
            name,
            fileName: `${name}.stl`,
            filePath: `todo/${name}.stl`,
            quantity: 1,
            ownerUserId: 'maker',
          }),
      ),
    )
    const ordered = [...ids].sort()
    const first = await repository.assetGenerationCandidates(undefined, 2)
    const second = await repository.assetGenerationCandidates(first.at(-1), 2)

    expect([...first, ...second]).toEqual(ordered)
  })

  it.skipIf(backend === 'postgres')('requeues existing previews through the compressed preview migration', async () => {
    const id = await repository.createRequest({
      name: 'Quantized preview',
      fileName: 'quantized.stl',
      filePath: 'todo/quantized.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.startAssetGeneration(id, ['geometry', 'thumbnail', 'preview'])
    await repository.finishAssetGeneration(id, 'geometry', { status: 'ready' })
    await repository.finishAssetGeneration(id, 'thumbnail', { status: 'ready', path: 'thumbnails/quantized.png' })
    await repository.finishAssetGeneration(id, 'preview', { status: 'ready', path: 'previews/quantized.phm' })
    const migration = fs
      .readFileSync(path.resolve('drizzle/0004_regenerate_compressed_previews.sql'), 'utf8')
      .replaceAll('--> statement-breakpoint', '')
    rawDatabase(repository.database).$client.exec(migration)
    expect(await repository.assetGenerationJobs(id)).toContainEqual(expect.objectContaining({ stage: 'preview', status: 'pending' }))
    expect(await repository.requestsNeedingAssets()).toEqual([id])
  })

  it('queries request metadata, ranges, statuses, facets, and whitelisted sorting', async () => {
    const bracket = await repository.createRequest({
      name: 'Bracket',
      fileName: 'secret-bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 3,
      ownerUserId: 'maker',
      notes: 'Use orange PETG',
      sourceUrl: 'https://example.com/bracket',
      thumbnailPath: 'thumbs/bracket.png',
      previewPath: 'previews/bracket.stl',
    })
    const gear = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'other',
    })
    await repository.moveCopies({ id: bracket, from: 'todo', to: 'in_progress', count: 1, filePath: 'todo/bracket.stl' })
    await repository.database.update(requests).set({ createdAt: 100, updatedAt: 300 }).where(eq(requests.id, bracket)).run()
    await repository.database.update(requests).set({ createdAt: 200, updatedAt: 200 }).where(eq(requests.id, gear)).run()

    expect(
      (
        await repository.queryRequests({
          filters: { query: 'orange', hasNotes: true, hasSource: true, hasThumbnail: true, hasPreview: true },
        })
      ).requests,
    ).toMatchObject([{ id: bracket }])
    expect((await repository.queryRequests({ filters: { requester: 'maker', minQuantity: 2, maxQuantity: 4 } })).requests).toMatchObject([
      { id: bracket },
    ])
    expect((await repository.queryRequests({ filters: { createdAfter: 150, updatedBefore: 250 } })).requests).toMatchObject([{ id: gear }])
    expect(
      (await repository.queryRequests({ filters: { hasNotes: false, hasSource: false, hasThumbnail: false, hasPreview: false } })).requests,
    ).toMatchObject([{ id: gear }])
    expect((await repository.queryRequests({ filters: { sort: 'name-desc' } })).requests.map((request) => request.name)).toEqual([
      'Gear',
      'Bracket',
    ])
    expect((await repository.queryRequests({ filters: { sort: 'quantity-desc' } })).requests.map((request) => request.quantity)).toEqual([
      3, 1,
    ])

    const result = await repository.queryRequests({ filters: { requester: 'maker' } })
    expect(result.facets).toMatchObject({ total: 1, available: 2 })
    expect(result.facets.requesters).toEqual([
      { value: 'maker', label: 'Maker', count: 1 },
      { value: 'other', label: 'Other', count: 1 },
    ])
  })

  it('excludes archived requests from queries until asked and restores them', async () => {
    const kept = await repository.createRequest({
      name: 'Kept',
      fileName: 'kept.stl',
      filePath: 'todo/kept.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const archived = await repository.createRequest({
      name: 'Archived',
      fileName: 'archived.stl',
      filePath: 'todo/archived.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })

    await repository.setRequestsArchived([archived, kept], 500)
    await repository.setRequestsArchived([kept], null)

    expect((await repository.queryRequests()).requests.map(({ id }) => id)).toEqual([kept])
    expect((await repository.queryRequests({ filters: { archived: true } })).requests.map(({ id }) => id)).toEqual([archived])
    expect((await repository.queryRequests({ includeArchived: true })).requests.map(({ id }) => id).sort()).toEqual([archived, kept].sort())
    expect(await repository.getRequest(archived)).toMatchObject({ archivedAt: 500 })
    expect(await repository.getRequest(kept)).toMatchObject({ archivedAt: undefined })
  })

  it('keeps requesters with duplicate display names distinct', async () => {
    await insertUser(repository, { id: 'alex-1', name: 'Alex', email: 'alex-1@example.com' })
    await insertUser(repository, { id: 'alex-2', name: 'Alex', email: 'alex-2@example.com' })
    for (const ownerUserId of ['alex-1', 'alex-2']) {
      await repository.createRequest({
        name: ownerUserId,
        fileName: `${ownerUserId}.stl`,
        filePath: `todo/${ownerUserId}.stl`,
        quantity: 1,
        ownerUserId,
      })
    }

    expect((await repository.queryRequests()).facets.requesters.filter(({ label }) => label === 'Alex')).toEqual([
      { value: 'alex-1', label: 'Alex', count: 1 },
      { value: 'alex-2', label: 'Alex', count: 1 },
    ])
    expect((await repository.queryRequests({ filters: { requester: 'alex-2' } })).requests.map(({ ownerUserId }) => ownerUserId)).toEqual([
      'alex-2',
    ])
  })

  it('filters mixed requests by print type and printer assignment', async () => {
    await stock(repository, 'printers', [
      {
        id: 'resin-printer',
        name: 'Resin printer',
        printType: 'resin',
        widthMm: 100,
        depthMm: 60,
        heightMm: 150,
      },
      {
        id: 'filament-printer',
        name: 'Filament printer',
        printType: 'filament',
        widthMm: 220,
        depthMm: 220,
        heightMm: 250,
      },
    ])

    const resin = await repository.createRequest({
      name: 'Resin model',
      fileName: 'resin.stl',
      filePath: 'todo/resin.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'resin-printer',
    })
    const filament = await repository.createRequest({
      name: 'Filament model',
      fileName: 'filament.stl',
      filePath: 'todo/filament.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'filament-printer',
    })
    const unassigned = await repository.createRequest({
      name: 'Unassigned filament model',
      fileName: 'unassigned.stl',
      filePath: 'todo/unassigned.stl',
      quantity: 1,
      ownerUserId: 'maker',
      requestedPrintType: 'filament',
    })

    expect((await repository.queryRequests({ filters: { printType: 'filament' } })).requests.map(({ id }) => id).sort()).toEqual(
      [unassigned, filament].sort(),
    )
    expect((await repository.queryRequests({ filters: { printerId: 'resin-printer' } })).requests.map(({ id }) => id)).toEqual([resin])
    expect((await repository.queryRequests({ filters: { printerId: null } })).requests.map(({ id }) => id)).toEqual([unassigned])
  })

  it('applies visibility and ownership before returning requests or facets', async () => {
    await insertUser(repository, { id: 'me', name: 'Me', email: 'me@example.com' })
    await insertUser(repository, { id: 'them', name: 'Them', email: 'them@example.com' })
    await repository.createRequest({
      name: 'Mine',
      fileName: 'mine.stl',
      filePath: 'todo/mine.stl',
      quantity: 1,
      ownerUserId: 'me',
    })
    await repository.createRequest({
      name: 'Theirs',
      fileName: 'theirs.stl',
      filePath: 'todo/theirs.stl',
      quantity: 1,
      ownerUserId: 'them',
    })
    const privateResult = await repository.queryRequests({ visibleToUserId: 'me' })
    expect(privateResult.requests.map((request) => request.name)).toEqual(['Mine'])
    expect(privateResult.facets).toMatchObject({ total: 1, available: 1 })
    expect((await repository.queryRequests({ ownerUserId: 'me' })).requests.map((request) => request.name)).toEqual(['Mine'])

    await repository.database.update(user).set({ name: 'Renamed' }).where(eq(user.id, 'me')).run()
    expect((await repository.queryRequests({ ownerUserId: 'me' })).requests[0]).toMatchObject({ ownerName: 'Renamed' })

    await expect(repository.database.delete(user).where(eq(user.id, 'me')).run()).rejects.toThrow()
    expect((await repository.listRequests()).find((request) => request.name === 'Mine')).toMatchObject({
      ownerUserId: 'me',
      ownerName: 'Renamed',
    })
  })

  it('only searches private file and email metadata when enabled', async () => {
    await repository.createRequest({
      name: 'Model',
      fileName: 'private-file.stl',
      filePath: 'todo/model.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    expect((await repository.queryRequests({ filters: { query: 'private-file' } })).requests).toHaveLength(0)
    expect(
      (await repository.queryRequests({ filters: { query: 'maker@example.com' }, searchPrivateMetadata: true })).requests,
    ).toHaveLength(1)
  })

  it('enforces quantity invariants and cascades status deletion', async () => {
    const id = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 2,
      ownerUserId: 'maker',
    })
    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, filePath: 'todo/gear.stl' })
    // Shrinking below the started-copies count is a typed refusal the service answers with a localized 409.
    await expect(repository.updateRequest(id, { quantity: 0 })).rejects.toMatchObject({ reason: 'quantityBelowStarted' })
    await repository.updateRequest(id, { quantity: 4, notes: 'four please', sourceUrl: 'https://example.com/gear' })
    expect(await repository.getRequest(id)).toMatchObject({
      quantity: 4,
      counts: { todo: 3, done: 1 },
      notes: 'four please',
      sourceUrl: 'https://example.com/gear',
    })
    await repository.deleteRequest(id)
    expect(await repository.getRequest(id)).toBeUndefined()
  })

  it('refuses shrinking a request below its started copies', async () => {
    const id = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 5,
      ownerUserId: 'maker',
    })
    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 3, filePath: 'todo/bracket.stl' })
    await expect(repository.updateRequest(id, { quantity: 2 })).rejects.toMatchObject({ reason: 'quantityBelowStarted' })
    // The guard leaves the request untouched and still allows shrinking down to the started count.
    expect(await repository.getRequest(id)).toMatchObject({ quantity: 5, counts: { todo: 2, done: 3 } })
    await repository.updateRequest(id, { quantity: 3 })
    expect(await repository.getRequest(id)).toMatchObject({ quantity: 3, counts: { todo: 0, done: 3 } })
  })

  it('cascades completed upload receipts when deleting their request', async () => {
    const id = await repository.createRequest({
      name: 'Uploaded gear',
      fileName: 'uploaded-gear.stl',
      filePath: 'todo/uploaded-gear.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    await repository.createUploadSession('completed-upload', 'owner', Date.now() + 60_000, 3)
    await repository.database.update(uploadSessions).set({ completedRequestId: id }).where(eq(uploadSessions.id, 'completed-upload')).run()

    await repository.deleteRequest(id)

    expect(await repository.database.select().from(uploadSessions).where(eq(uploadSessions.id, 'completed-upload')).get()).toBeUndefined()
  })

  it('round-trips JSON settings by key', async () => {
    expect(await repository.getSetting('storage')).toBeUndefined()
    await repository.setSetting('storage', { adapter: 'local', root: '/prints' })
    expect(await repository.getSetting('storage')).toEqual({ adapter: 'local', root: '/prints' })
    await repository.setSetting('storage', { adapter: 's3', bucket: 'prints' })
    expect(await repository.getSetting('storage')).toEqual({ adapter: 's3', bucket: 'prints' })
  })

  it('starts users with no onboarding progress', async () => {
    await expect(repository.getUserOnboarding('maker')).resolves.toEqual({ completedTasks: [], skippedTasks: [], celebratedTasks: [] })
  })

  it('persists onboarding progress per user', async () => {
    await repository.saveUserOnboarding('maker', {
      completedTasks: ['upload', 'inspect'],
      skippedTasks: ['download'],
      celebratedTasks: ['upload'],
    })

    await expect(repository.getUserOnboarding('maker')).resolves.toEqual({
      completedTasks: ['upload', 'inspect'],
      skippedTasks: ['download'],
      celebratedTasks: ['upload'],
    })
  })

  it('isolates workspace onboarding tasks while sharing learning progress', async () => {
    const firstWorkspace = (await repository.listWorkspacesForUser('maker'))[0]
    const secondWorkspace = await repository.createWorkspace({ id: 'maker' }, 'Second workspace')
    await repository.saveUserOnboarding(
      'maker',
      { completedTasks: ['upload', 'printers'], skippedTasks: ['stock'], celebratedTasks: ['upload', 'printers'] },
      firstWorkspace.id,
    )

    await expect(repository.getUserOnboarding('maker', firstWorkspace.id)).resolves.toEqual({
      completedTasks: ['upload', 'printers'],
      skippedTasks: ['stock'],
      celebratedTasks: ['upload', 'printers'],
    })
    await expect(repository.getUserOnboarding('maker', secondWorkspace.id)).resolves.toEqual({
      completedTasks: ['upload'],
      skippedTasks: [],
      celebratedTasks: ['upload'],
    })
  })

  it('isolates notification preferences per workspace membership', async () => {
    const first = await repository.scoped((await repository.listWorkspacesForUser('maker'))[0].id)
    const second = await repository.scoped((await repository.createWorkspace({ id: 'maker' }, 'Second workspace')).id)
    await first.setNotificationPreference('maker', 'print-ready', false)

    expect([await first.notificationPreferences('maker'), await second.notificationPreferences('maker')]).toEqual([
      { 'print-ready': false },
      { 'print-ready': true },
    ])
  })

  it('has no notification preferences for non-members', async () => {
    const workspace = await repository.createWorkspace({ id: 'maker' }, 'Second workspace')
    await expect((await repository.scoped(workspace.id)).notificationPreferences('owner')).resolves.toBeUndefined()
  })

  it('updates and deletes settings in one transaction', async () => {
    await repository.setSetting('old-setting', { enabled: true })

    await repository.setSettings({ 'new-setting': { enabled: false } }, ['old-setting'])

    expect(await Promise.all([repository.getSetting('old-setting'), repository.getSetting('new-setting')])).toEqual([
      undefined,
      { enabled: false },
    ])
  })

  const ipa: Consumable = { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 8 }

  function usageEvent(overrides: Partial<UsageEvent> = {}): UsageEvent {
    return {
      id: crypto.randomUUID(),
      transactionId: 'transaction',
      stage: 'stock',
      kind: 'restock',
      consumableId: 'ipa',
      amount: 1_000,
      unit: 'ml',
      createdAt: 1_000,
      ...overrides,
    }
  }

  it('lists usage newest first with only the requested filters', async () => {
    await stock(repository, 'consumables', [ipa])
    await repository.appendUsageEvents([
      usageEvent({ id: 'old', requestId: 'print', createdAt: 1_000 }),
      usageEvent({ id: 'new', requestId: 'print', createdAt: 2_000 }),
      usageEvent({ id: 'other', requestId: 'other-print', createdAt: 3_000 }),
    ])

    expect((await repository.listUsage({ requestId: 'print' })).map((event) => event.id)).toEqual(['new', 'old'])
  })

  it('lists usage within a time range', async () => {
    await stock(repository, 'consumables', [ipa])
    await repository.appendUsageEvents([
      usageEvent({ id: 'before', createdAt: 999 }),
      usageEvent({ id: 'inside', createdAt: 1_000 }),
      usageEvent({ id: 'after', createdAt: 2_000 }),
    ])

    expect((await repository.listUsage({ from: 1_000, to: 2_000 })).map((event) => event.id)).toEqual(['inside'])
  })

  describe('deleting an inventory item', () => {
    const saturn: PrinterProfile = { id: 'saturn', name: 'Saturn', printType: 'resin', archived: true }
    const wash: EquipmentItem = {
      id: 'wash',
      name: 'Wash',
      kind: 'wash',
      stage: 'finishing',
      powerWatts: 50,
      minutesPerUse: 10,
      supplies: [{ consumableId: ipa.id, amountPerUse: 100 }],
    }
    const accept = () => undefined

    async function assignedPrint() {
      return await repository.createRequest({
        name: 'Assigned',
        fileName: 'assigned.stl',
        filePath: 'todo/assigned.stl',
        quantity: 1,
        ownerUserId: 'maker',
        printerId: saturn.id,
      })
    }

    beforeEach(async () => {
      await stock(repository, 'printers', [saturn])
      await stock(repository, 'consumables', [ipa])
      await stock(repository, 'equipment', [wash])
    })

    it('counts what names a printer', async () => {
      const requestId = await assignedPrint()
      await repository.createPlate({
        id: 'plate',
        printerId: saturn.id,
        otherStuff: false,
        items: [{ requestId, copies: 1 }],
        createdAt: 1,
      })
      await repository.appendUsageEvents([
        usageEvent({ stage: 'printing', kind: 'use', printerId: saturn.id, consumableId: undefined, unit: 'minute' }),
        usageEvent({ kind: 'replace', printerId: saturn.id }),
      ])

      expect(await repository.inventoryReferences('printers', saturn.id)).toEqual({
        requests: 1,
        plates: 1,
        usage: 1,
        stock: 1,
        supplies: 0,
        parts: 0,
        bought: 0,
        storeProducts: 0,
        materials: 0,
        quotingPresets: 0,
        estimates: 0,
      })
    })

    it('unlinks a deleted material from the prints made in it and keeps their estimate', async () => {
      const grey: ResinConsumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 30, densityGramsPerMl: 1.1, archived: true }
      await stock(repository, 'consumables', [grey])
      const requestId = await assignedPrint()
      await repository.updateRequest(requestId, { materialId: grey.id, estimatedMaterialOverride: 12, estimatedPrintMinutesOverride: 90 })

      await repository.deleteInventoryItem('consumables', grey.id, accept)

      expect(await repository.getRequest(requestId)).toMatchObject({
        materialId: undefined,
        printerId: saturn.id,
        estimatedMaterialOverride: 12,
        estimatedPrintMinutesOverride: 90,
      })
    })

    it('unlinks a deleted printer from its prints and plates', async () => {
      const requestId = await assignedPrint()
      await repository.createPlate({
        id: 'plate',
        printerId: saturn.id,
        otherStuff: false,
        items: [{ requestId, copies: 1 }],
        createdAt: 1,
      })

      await repository.deleteInventoryItem('printers', saturn.id, accept)

      expect({
        request: await repository.getRequest(requestId),
        plate: (await repository.listPlates())[0]?.printerId,
        printers: await repository.listInventory('printers'),
      }).toMatchObject({ request: { printerId: undefined, requestedPrintType: 'resin' }, plate: undefined, printers: [] })
    })

    it('ends a running plate whose last print is deleted', async () => {
      const requestId = await assignedPrint()
      await repository.createPlate({
        id: 'plate',
        printerId: saturn.id,
        otherStuff: false,
        items: [{ requestId, copies: 1 }],
        stage: 'in_progress',
        createdAt: 1,
      })

      await repository.deleteRequest(requestId)

      expect((await repository.listPlates())[0]?.stage).toBeUndefined()
    })

    it('keeps the name of a deleted item on what it was used for', async () => {
      await repository.appendUsageEvents([
        usageEvent({ id: 'restock' }),
        usageEvent({ id: 'wash-run', stage: 'finishing', kind: 'use', equipmentId: wash.id, consumableId: undefined, unit: 'minute' }),
        usageEvent({ id: 'wash-ipa', stage: 'finishing', kind: 'use', equipmentId: wash.id }),
      ])

      await repository.deleteInventoryItem('consumables', ipa.id, accept)
      await repository.deleteInventoryItem('equipment', wash.id, accept)

      expect(
        (await repository.listUsage({}))
          .map(({ id, consumableId, equipmentId, deletedItemName, deletedItemKind }) => ({
            id,
            consumableId,
            equipmentId,
            deletedItemName,
            deletedItemKind,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      ).toEqual([
        { id: 'restock', consumableId: undefined, equipmentId: undefined, deletedItemName: 'IPA', deletedItemKind: 'supply' },
        { id: 'wash-ipa', consumableId: undefined, equipmentId: undefined, deletedItemName: 'IPA', deletedItemKind: 'supply' },
        { id: 'wash-run', consumableId: undefined, equipmentId: undefined, deletedItemName: 'Wash', deletedItemKind: 'equipment' },
      ])
    })

    it('stops equipment using a deleted consumable', async () => {
      await repository.deleteInventoryItem('consumables', ipa.id, accept)

      expect((await repository.listInventory('equipment'))[0].supplies).toEqual([])
    })

    it('changes nothing when the check refuses', async () => {
      await repository.appendUsageEvents([usageEvent({ id: 'restock' })])

      await repository
        .deleteInventoryItem('consumables', ipa.id, () => {
          throw new Response('no', { status: 409 })
        })
        .catch(() => undefined)

      expect({
        library: (await repository.listInventory('consumables')).map(({ id }) => id),
        usage: (await repository.listUsage({})).map(({ consumableId }) => consumableId),
      }).toEqual({ library: [ipa.id], usage: [ipa.id] })
    })

    it('leaves another workspace’s item of the same ID alone', async () => {
      const other = await repository.scoped((await repository.createWorkspace({ id: 'maker' }, 'Second farm')).id)
      await stock(other, 'consumables', [ipa])
      await other.appendUsageEvents([usageEvent({ id: 'theirs' })])

      await repository.deleteInventoryItem('consumables', ipa.id, accept)

      expect({
        library: (await other.listInventory('consumables')).map(({ id }) => id),
        usage: (await other.listUsage({})).map(({ consumableId }) => consumableId),
      }).toEqual({ library: [ipa.id], usage: [ipa.id] })
    })
  })

  describe('online stores', () => {
    const shop = {
      id: '6f1d3c1e-58a4-4f40-9f55-6a1d1c0a7b01',
      provider: 'shopify' as const,
      shop: 'northside-prints.myshopify.com',
      credentialsJson: '{"sealed":true}',
      webhookId: 'gid://shopify/WebhookSubscription/1',
    }
    const red: Consumable = { id: 'red', kind: 'filament', name: 'PLA Red', pricePerKg: 20, archived: true }
    const order: StoreOrder = {
      id: 'order-1',
      number: '#1001',
      lines: [
        { id: 'line-1', productId: 'dragon', title: 'Dragon', quantity: 2 },
        { id: 'line-2', productId: 'stickers', title: 'Sticker pack', quantity: 1 },
        { id: 'line-3', title: 'Gift note', quantity: 1 },
      ],
    }

    const none = new Map<string, NewPrintRequest>()
    const fromOrder = (name: string): NewPrintRequest => ({
      name,
      quantity: 2,
      ownerUserId: null,
      contact: { name: 'Ada Buyer', email: 'ada@example.com' },
      sourceUrl: `https://${shop.shop}/admin/orders/order-1`,
    })

    async function model() {
      return await repository.createRequest({
        name: 'Dragon',
        fileName: 'dragon.stl',
        filePath: 'todo/dragon.stl',
        quantity: 1,
        ownerUserId: 'maker',
      })
    }

    it('records each order line once and lists the products the orders named, newest title first', async () => {
      await repository.createStoreConnection(shop, 1)

      expect(await repository.recordStoreOrder(shop.id, order, none, 2)).toEqual([
        { lineId: 'line-1' },
        { lineId: 'line-2' },
        { lineId: 'line-3' },
      ])
      expect(await repository.recordStoreOrder(shop.id, order, none, 3)).toEqual([])
      await repository.recordStoreOrder(
        shop.id,
        { id: 'order-2', number: '#1002', lines: [{ id: 'line-4', productId: 'dragon', title: 'Dragon XL', quantity: 1 }] },
        none,
        4,
      )

      expect(await repository.listStoreConnections()).toEqual([
        { id: shop.id, provider: 'shopify', shop: shop.shop, createdAt: 1, receivedAt: 4 },
      ])
      expect(await repository.listStoreProducts()).toEqual([
        { connectionId: shop.id, productId: 'dragon', title: 'Dragon XL', orders: 2 },
        { connectionId: shop.id, productId: 'stickers', title: 'Sticker pack', orders: 1 },
      ])
    })

    it('records a large order, a line it names twice, and the same delivery arriving twice at once, each line once', async () => {
      await repository.createStoreConnection(shop, 1)
      const lines = Array.from({ length: 1_201 }, (_, index) => ({ id: `bulk-${index}`, title: `Custom ${index}`, quantity: 1 }))
      const large = { id: 'order-large', number: '#2000', lines: [...lines, { ...lines[0]!, title: 'Again' }] }

      const [first, second] = await Promise.all([
        repository.recordStoreOrder(shop.id, large, none, 2),
        repository.recordStoreOrder(shop.id, large, none, 2),
      ])

      expect([...first!, ...second!].map(({ lineId }) => lineId).sort()).toEqual(lines.map(({ id }) => id).sort())
      expect(await repository.recordStoreOrder(shop.id, large, none, 3)).toEqual([])
    })

    it('counts an order once and lists its product once when the order names the product on two lines', async () => {
      await repository.createStoreConnection(shop, 1)
      await repository.recordStoreOrder(
        shop.id,
        {
          id: 'order-3',
          number: '#1003',
          lines: [
            { id: 'line-5', productId: 'dragon', title: 'Dragon (red)', quantity: 1 },
            { id: 'line-6', productId: 'dragon', title: 'Dragon (blue)', quantity: 1 },
          ],
        },
        none,
        2,
      )

      expect(await repository.listStoreProducts()).toEqual([
        { connectionId: shop.id, productId: 'dragon', title: 'Dragon (red)', orders: 1 },
      ])
    })

    it('keeps one link per product, and unlinks a deleted model and material', async () => {
      await repository.createStoreConnection(shop, 1)
      await repository.recordStoreOrder(shop.id, order, none, 2)
      await stock(repository, 'consumables', [red])
      const modelRequestId = await model()

      await repository.setStoreProductLink(shop.id, { productId: 'stickers', printed: false }, 3)
      await repository.setStoreProductLink(shop.id, { productId: 'dragon', printed: false }, 3)
      await repository.setStoreProductLink(shop.id, { productId: 'dragon', printed: true, modelRequestId, consumableId: red.id }, 4)
      const dragon = { productId: 'dragon', printed: true, modelRequestId, consumableId: red.id }
      expect((await repository.listStoreProducts()).map(({ link }) => link)).toEqual([dragon, { productId: 'stickers', printed: false }])
      expect(await repository.listStoreModels()).toEqual([{ id: modelRequestId, name: 'Dragon', fileName: 'dragon.stl', archived: false }])
      expect((await repository.inventoryReferences('consumables', red.id)).storeProducts).toBe(1)

      await repository.deleteInventoryItem('consumables', red.id, () => undefined)
      await repository.deleteRequest(modelRequestId)

      expect((await repository.listStoreProducts())[0]?.link).toEqual({ productId: 'dragon', printed: true })
    })

    it('keeps one connection per store in a workspace, and lets another workspace or platform connect the same address', async () => {
      const other = await repository.scoped((await repository.createWorkspace({ id: 'maker' }, 'Second farm')).id)
      const again = { ...shop, id: '6f1d3c1e-58a4-4f40-9f55-6a1d1c0a7b03', webhookId: 'gid://shopify/WebhookSubscription/2' }

      expect([
        await repository.createStoreConnection(shop, 1),
        await repository.createStoreConnection(again, 2),
        await repository.createStoreConnection({ ...again, provider: 'woocommerce' }, 3),
        await other.createStoreConnection({ ...again, id: '6f1d3c1e-58a4-4f40-9f55-6a1d1c0a7b04' }, 4),
      ]).toEqual([true, false, true, true])
      expect(await repository.storeConnection(again.id)).toMatchObject({ provider: 'woocommerce' })
      expect((await repository.listStoreConnections()).map(({ provider }) => provider)).toEqual(['shopify', 'woocommerce'])
    })

    it('finds a connection by its webhook URL from any workspace, with the store’s webhook ID, and keeps it to its own', async () => {
      await repository.createStoreConnection(shop, 1)
      const other = await repository.scoped((await repository.createWorkspace({ id: 'maker' }, 'Second farm')).id)

      expect(await other.storeConnectionForWebhook(shop.id)).toEqual({
        workspace: { id: 'test-workspace', name: expect.any(String), slug: expect.any(String) },
        connection: { id: shop.id, provider: 'shopify', shop: shop.shop, credentialsJson: shop.credentialsJson, webhookId: shop.webhookId },
      })
      expect(await other.storeConnectionForWebhook('6f1d3c1e-58a4-4f40-9f55-6a1d1c0a7b02')).toBeUndefined()
      expect([
        await other.listStoreConnections(),
        await other.storeConnection(shop.id),
        await other.deleteStoreConnection(shop.id),
      ]).toEqual([[], undefined, false])
      await expect(other.createStoreConnection(shop, 2)).rejects.toThrow()
      expect(await repository.storeConnection(shop.id)).toEqual(shop)
    })

    it('makes the request it is given for a new line with the line, and nothing for a line it recorded before', async () => {
      await repository.createStoreConnection(shop, 1)

      const recorded = await repository.recordStoreOrder(shop.id, order, new Map([['line-1', fromOrder('Dragon')]]), 2)
      const replayed = await repository.recordStoreOrder(shop.id, order, new Map([['line-1', fromOrder('Dragon again')]]), 3)

      expect(recorded).toEqual([{ lineId: 'line-1', requestId: expect.any(String) }, { lineId: 'line-2' }, { lineId: 'line-3' }])
      expect(replayed).toEqual([])
      expect(await repository.listRequests()).toEqual([
        expect.objectContaining({
          id: recorded[0]?.requestId,
          name: 'Dragon',
          quantity: 2,
          ownerUserId: null,
          contact: { name: 'Ada Buyer', email: 'ada@example.com' },
        }),
      ])
    })

    it('records none of an order’s lines when one of its requests cannot be made', async () => {
      await repository.createStoreConnection(shop, 1)
      const lineRequests = new Map([
        ['line-1', fromOrder('Dragon')],
        ['line-2', { ...fromOrder('Sticker pack'), sourceUrl: ' ' }],
      ])

      await expect(repository.recordStoreOrder(shop.id, order, lineRequests, 2)).rejects.toBeInstanceOf(Response)

      expect([await repository.listStoreProducts(), await repository.listRequests()]).toEqual([[], []])
      expect(await repository.recordStoreOrder(shop.id, order, none, 3)).toHaveLength(3)
    })

    it('lists the requests a product’s lines made that still wait for a model, and keeps a line its request outlived', async () => {
      await repository.createStoreConnection(shop, 1)
      const first = await repository.recordStoreOrder(shop.id, order, new Map([['line-1', fromOrder('Dragon')]]), 2)
      const second = await repository.recordStoreOrder(
        shop.id,
        { id: 'order-2', number: '#1002', lines: [{ id: 'line-4', productId: 'dragon', title: 'Dragon', quantity: 1 }] },
        new Map([['line-4', fromOrder('Dragon')]]),
        3,
      )
      const [waiting, later] = [first[0]!.requestId!, second[0]!.requestId!]
      const modelled = await model()

      expect(await repository.storeRequestsWaitingForModel(shop.id, 'dragon')).toEqual([waiting, later])
      expect(await repository.storeRequestsWaitingForModel(shop.id, 'stickers')).toEqual([])

      await repository.deleteRequest(waiting)
      await repository.beginOperation('copy', {
        kind: 'copyModel',
        requestId: later,
        sourceRequestId: modelled,
        sourcePath: 'todo/dragon.stl',
        destinationPath: `todo/${later}/dragon.stl`,
        fileName: 'dragon.stl',
      })
      // A request whose copy is still running waits on that copy, not for another.
      expect(await repository.storeRequestsWaitingForModel(shop.id, 'dragon')).toEqual([])
      expect(
        await repository.completeCopyModelOperation('copy', {
          kind: 'copyModel',
          requestId: later,
          sourceRequestId: modelled,
          sourcePath: 'todo/dragon.stl',
          destinationPath: `todo/${later}/dragon.stl`,
          fileName: 'dragon.stl',
        }),
      ).toBe(true)

      expect(await repository.storeRequestsWaitingForModel(shop.id, 'dragon')).toEqual([])
      expect(await repository.getRequest(later)).toMatchObject({ fileName: 'dragon.stl', filePath: `todo/${later}/dragon.stl` })
      expect(await repository.recordStoreOrder(shop.id, order, new Map([['line-1', fromOrder('Dragon')]]), 4)).toEqual([])
      expect((await repository.listStoreProducts())[0]).toMatchObject({ productId: 'dragon', orders: 2 })
    })

    it('leaves a request that got a model meanwhile with its own, and still commits the copy', async () => {
      await repository.createStoreConnection(shop, 1)
      const own = await model()
      const copy = {
        kind: 'copyModel' as const,
        requestId: own,
        sourceRequestId: own,
        sourcePath: 'todo/dragon.stl',
        destinationPath: `todo/${own}/other.stl`,
        fileName: 'other.stl',
      }
      await repository.beginOperation('copy', copy)

      await expect(repository.completeCopyModelOperation('copy', { ...copy, fileName: 'changed.stl' })).rejects.toThrow(
        'operation payload mismatch',
      )
      expect(await repository.completeCopyModelOperation('copy', copy)).toBe(false)

      expect(await repository.getRequest(own)).toMatchObject({ fileName: 'dragon.stl', filePath: 'todo/dragon.stl' })
      expect(await repository.listOperations()).toEqual([{ id: 'copy', state: 'committed', payload: copy, updatedAt: expect.any(Number) }])
    })

    it('lets one run claim a journaled copy from the time it read, and lists only copies unchanged since a moment', async () => {
      await repository.createStoreConnection(shop, 1)
      const own = await model()
      const copy = {
        kind: 'copyModel' as const,
        requestId: own,
        sourceRequestId: own,
        sourcePath: 'todo/dragon.stl',
        destinationPath: `todo/${own}/copy.stl`,
        fileName: 'copy.stl',
      }
      await repository.beginOperation('copy', copy, 1_000)
      expect(await repository.listOperations(1_000)).toEqual([])
      expect(await repository.listOperations(1_001)).toEqual([{ id: 'copy', state: 'prepared', payload: copy, updatedAt: 1_000 }])

      // A claim within the millisecond it read still moves the row, so a second run that read the same time loses.
      expect(await repository.claimOperation('copy', 1_000, 1_000)).toBe(true)
      expect(await repository.claimOperation('copy', 1_000, 5_000)).toBe(false)
      expect(await repository.listOperations()).toMatchObject([{ id: 'copy', updatedAt: 1_001 }])
      expect(await repository.claimOperation('missing', 1_000, 5_000)).toBe(false)
    })

    it('keeps a WooCommerce site beside a Shopify store, and finds it by its webhook URL with its webhook ID', async () => {
      const site = {
        id: '6f1d3c1e-58a4-4f40-9f55-6a1d1c0a7b03',
        provider: 'woocommerce' as const,
        shop: 'https://example.com/store',
        credentialsJson: '{"sealed":true}',
        webhookId: '41',
      }
      await repository.createStoreConnection(shop, 1)
      await repository.createStoreConnection(site, 2)

      expect((await repository.listStoreConnections()).map(({ provider }) => provider).sort()).toEqual(['shopify', 'woocommerce'])
      expect((await repository.storeConnectionForWebhook(site.id))?.connection).toEqual(site)
    })

    it('forgets a connection’s order lines and product links with it', async () => {
      await repository.createStoreConnection({ ...shop, webhookId: undefined }, 1)
      await repository.recordStoreOrder(shop.id, order, none, 2)
      await repository.setStoreProductLink(shop.id, { productId: 'dragon', printed: false }, 3)
      expect((await repository.storeConnection(shop.id))?.webhookId).toBeUndefined()

      expect(await repository.deleteStoreConnection(shop.id)).toBe(true)
      expect(await repository.storeConnection(shop.id)).toBeUndefined()
      await repository.createStoreConnection(shop, 4)

      expect(await repository.listStoreProducts()).toEqual([])
    })
  })

  it('sums live stock per consumable, kind, and unit', async () => {
    await stock(repository, 'consumables', [ipa])
    await repository.appendUsageEvents([
      usageEvent({ id: 'first', transactionId: 'first' }),
      usageEvent({ id: 'second', transactionId: 'second', amount: 500 }),
      usageEvent({ id: 'used', transactionId: 'used', kind: 'use', amount: 40 }),
    ])
    await repository.undoUsageTransaction('second', 2_000)

    expect(await repository.stockTotals()).toEqual(
      expect.arrayContaining([
        { consumableId: 'ipa', kind: 'restock', unit: 'ml', amount: 1_000 },
        { consumableId: 'ipa', kind: 'use', unit: 'ml', amount: 40 },
      ]),
    )
  })

  describe('recorded plate items', () => {
    async function print(target: DrizzleRepository, name: string) {
      const requestId = await target.createRequest({
        name,
        fileName: `${name}.stl`,
        filePath: `todo/${name}.stl`,
        quantity: 2,
        ownerUserId: 'owner',
      })
      await target.setModelDimensions(requestId, { widthMm: 40, depthMm: 40, heightMm: 12 }, 9000, 4200)
      return requestId
    }

    async function recordedPlate(
      target: DrizzleRepository,
      id: string,
      requestIds: string[],
      recording?: { method: 'measured' | 'volume' | 'estimate' | 'even'; otherAmount: number },
    ) {
      await target.createPlate({ id, otherStuff: false, items: requestIds.map((requestId) => ({ requestId, copies: 2 })), createdAt: 1 })
      if (!recording) return
      await target.recordPlate(id, 2, () => ({
        recording: { transactionId: `tx-${id}`, source: 'file', unit: 'g', minutes: 90, overheadAmount: 0, recordedAt: 2, ...recording },
        items: requestIds.map((requestId) => ({ requestId, copies: 2, amount: 24, minutes: 45 })),
        events: [],
        superseded: [],
      }))
    }

    it('leaves out a plate once any write puts another model on its request, an older release’s too, and not for a move', async () => {
      const moved = await print(repository, 'moved')
      const replaced = await print(repository, 'replaced')
      await recordedPlate(repository, 'both', [moved, replaced], { method: 'measured', otherAmount: 0 })
      // As a release before model revisions replaces a model: under its attach operation, the file name and path, and
      // no revision.
      const workspaceId = (await repository.database.select({ workspaceId: requests.workspaceId }).from(requests).get())!.workspaceId
      await repository.database
        .insert(operations)
        .values({
          id: 'older-attach',
          workspaceId,
          kind: 'attach',
          requestId: replaced,
          payloadJson: '{}',
          state: 'assets_moved',
          createdAt: 3,
          updatedAt: 3,
        })
        .run()
      await repository.database
        .update(requests)
        .set({ fileName: 'replaced.stl', filePath: 'todo/replaced.stl', updatedAt: 3 })
        .where(eq(requests.id, replaced))
        .run()
      await repository.database.update(operations).set({ state: 'committed' }).where(eq(operations.id, 'older-attach')).run()
      // A stage move writes only the path, and a measurement pass locks the row without writing the file name.
      await repository.moveCopies({ id: moved, from: 'todo', to: 'in_progress', count: 1, filePath: 'in_progress/moved.stl' })
      await repository.setModelDimensions(moved, { widthMm: 40, depthMm: 40, heightMm: 12 }, 9000, 4200, ['geometry'])

      expect((await repository.recordedPlateItems(10)).map(({ requestId }) => requestId)).toEqual([moved])
      expect(
        await repository.database
          .select({ id: requests.id, modelRevision: requests.modelRevision })
          .from(requests)
          .where(inArray(requests.id, [moved, replaced]))
          .orderBy(requests.name)
          .all(),
      ).toEqual([
        { id: moved, modelRevision: 0 },
        { id: replaced, modelRevision: 1 },
      ])
    })

    it('reads each print on a recorded plate whose figures may be its own, with its recording and model', async () => {
      const bracket = await print(repository, 'bracket')
      const hook = await print(repository, 'hook')
      const clip = await print(repository, 'clip')
      const knob = await print(repository, 'knob')
      const spare = await print(repository, 'spare')
      await recordedPlate(repository, 'measured', [bracket, hook], { method: 'measured', otherAmount: 0 })
      await recordedPlate(repository, 'alone', [clip], { method: 'volume', otherAmount: 0 })
      await recordedPlate(repository, 'shared', [knob], { method: 'estimate', otherAmount: 8 })
      await recordedPlate(repository, 'planned', [spare])

      const model = { modelVolumeMm3: 9000, modelSurfaceAreaMm2: 4200, modelHeightMm: 12 }
      const figures = { copies: 2, amount: 24, minutes: 45, unit: 'g', otherAmount: 0, plateMinutes: 90, modelRevisionVerified: true }
      expect(sortBy(await repository.recordedPlateItems(10), ({ requestId }) => requestId)).toEqual(
        sortBy(
          [
            { requestId: bracket, method: 'measured', modelRevision: 0, ...figures, ...model },
            { requestId: hook, method: 'measured', modelRevision: 0, ...figures, ...model },
            { requestId: clip, method: 'volume', modelRevision: 0, ...figures, ...model },
          ],
          ({ requestId }) => requestId,
        ),
      )
    })

    it("never reads another workspace's plates", async () => {
      const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      await recordedPlate(other, 'their-plate', [await print(other, 'theirs')], { method: 'measured', otherAmount: 0 })

      expect(await repository.recordedPlateItems(10)).toEqual([])
    })

    it('reads the prints of only the latest recorded plates, up to the limit', async () => {
      const older = await print(repository, 'older')
      const newer = await print(repository, 'newer')
      await recordedPlate(repository, 'older', [older], { method: 'measured', otherAmount: 0 })
      await recordedPlate(repository, 'newer', [newer], { method: 'measured', otherAmount: 0 })
      await recordedPlate(repository, 'planned', [await print(repository, 'planned')])

      expect((await repository.recordedPlateItems(1)).map(({ requestId }) => requestId)).toEqual([newer])
    })
  })

  describe('maintenance totals', () => {
    const tank: Consumable = {
      id: 'tank',
      kind: 'part',
      name: 'Tank',
      printType: 'resin',
      price: 119,
      lifespan: 190,
      lifespanUnit: 'plates',
    }

    function run(overrides: Partial<UsageEvent> = {}) {
      return usageEvent({
        stage: 'printing',
        kind: 'use',
        consumableId: undefined,
        printerId: 'form-4',
        amount: 120,
        unit: 'minute',
        copies: 2,
        ...overrides,
      })
    }

    function replacement(createdAt: number, overrides: Partial<UsageEvent> = {}) {
      return usageEvent({
        transactionId: `replace-${createdAt}`,
        kind: 'replace',
        consumableId: 'tank',
        printerId: 'form-4',
        amount: 1,
        unit: 'item',
        createdAt,
        ...overrides,
      })
    }

    beforeEach(async () => {
      await stock(repository, 'printers', [{ id: 'form-4', name: 'Form 4', printType: 'resin' }])
      await stock(repository, 'consumables', [ipa, tank])
    })

    it('totals every printing run of a printer, estimates of past prints included', async () => {
      await repository.appendUsageEvents([run(), run({ estimated: true, amount: 60, copies: 1 })])

      expect((await repository.maintenanceTotals()).printers).toEqual([
        { printerId: 'form-4', all: { minutes: 180, plates: 3 }, recorded: { minutes: 120, plates: 2 } },
      ])
    })

    it('leaves undone runs out of a printer’s totals', async () => {
      await repository.appendUsageEvents([run(), run({ transactionId: 'undone' })])
      await repository.undoUsageTransaction('undone', 5_000)

      expect((await repository.maintenanceTotals()).printers[0].all.minutes).toBe(120)
    })

    it('leaves the material and part wear a print recorded out of its runs', async () => {
      await repository.appendUsageEvents([
        run(),
        run({ consumableId: 'tank', unit: 'plate', amount: 2 }),
        run({ consumableId: 'ipa', unit: 'ml', amount: 40 }),
      ])

      expect((await repository.maintenanceTotals()).printers[0].all.minutes).toBe(120)
    })

    it('leaves the wear of a deleted part, which lost its ID, out of the printer’s runs', async () => {
      await repository.appendUsageEvents([run(), run({ deletedItemKind: 'part', deletedItemName: 'Screen' })])

      expect((await repository.maintenanceTotals()).printers[0].all.minutes).toBe(120)
    })

    it('counts a run without copies as one plate', async () => {
      await repository.appendUsageEvents([run({ copies: undefined })])

      expect((await repository.maintenanceTotals()).printers[0].all.plates).toBe(1)
    })

    it('totals the recorded runs since a part’s last replacement on the printer', async () => {
      await repository.appendUsageEvents([
        run({ createdAt: 1_000 }),
        replacement(2_000),
        run({ createdAt: 3_000 }),
        replacement(4_000),
        run({ createdAt: 5_000, copies: 3 }),
        run({ createdAt: 6_000, estimated: true }),
      ])

      expect((await repository.maintenanceTotals()).replacements).toEqual([
        { printerId: 'form-4', consumableId: 'tank', replacedAt: 4_000, since: { minutes: 120, plates: 3 } },
      ])
    })

    it('counts nothing since a replacement no run followed', async () => {
      await repository.appendUsageEvents([run({ createdAt: 1_000 }), replacement(2_000)])

      expect((await repository.maintenanceTotals()).replacements[0].since).toEqual({ minutes: 0, plates: 0 })
    })

    it('leaves an undone replacement out', async () => {
      await repository.appendUsageEvents([replacement(2_000)])
      await repository.undoUsageTransaction('replace-2000', 3_000)

      expect((await repository.maintenanceTotals()).replacements).toEqual([])
    })

    it('keeps maintenance totals within their workspace', async () => {
      await repository.appendUsageEvents([run(), replacement(2_000)])
      const secondary = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)

      expect(await secondary.maintenanceTotals()).toEqual({ printers: [], replacements: [] })
    })
  })
  it('sums what was used lately per consumable, from when its stock was first logged', async () => {
    await stock(repository, 'consumables', [ipa])
    await repository.appendUsageEvents([
      usageEvent({ id: 'stocked', transactionId: 'stocked', createdAt: 1_000 }),
      usageEvent({ id: 'old-use', transactionId: 'old-use', kind: 'use', amount: 30, createdAt: 2_000 }),
      usageEvent({ id: 'use', transactionId: 'use', kind: 'use', amount: 40, createdAt: 5_000 }),
      usageEvent({ id: 'waste', transactionId: 'waste', kind: 'waste', amount: 10, createdAt: 6_000 }),
      usageEvent({ id: 'estimate', transactionId: 'estimate', kind: 'use', amount: 99, createdAt: 500, estimated: true }),
    ])

    expect(await repository.recentStockUse(4_000)).toEqual([{ consumableId: 'ipa', unit: 'ml', used: 50, firstAt: 1_000 }])
  })

  it('undoes every live event of a transaction once', async () => {
    await stock(repository, 'consumables', [ipa])
    await repository.appendUsageEvents([usageEvent({ id: 'printer' }), usageEvent({ id: 'material' })])

    expect([
      await repository.undoUsageTransaction('transaction', 2_000),
      await repository.undoUsageTransaction('transaction', 3_000),
    ]).toEqual([2, 0])
  })

  it('keeps usage within its workspace', async () => {
    await stock(repository, 'consumables', [ipa])
    const secondary = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
    await repository.appendUsageEvents([usageEvent()])

    expect([
      await secondary.listUsage({}),
      await secondary.stockTotals(),
      await secondary.recentStockUse(0),
      await secondary.undoUsageTransaction('transaction', 2_000),
    ]).toEqual([[], [], [], 0])
  })

  describe('charged prints', () => {
    const october = new Date(2026, 9, 20).getTime()
    const november = new Date(2026, 10, 12).getTime()

    async function chargedPrint(target = repository) {
      const id = await target.createRequest({
        name: 'Model',
        fileName: 'model.stl',
        filePath: 'todo/model.stl',
        quantity: 1,
        ownerUserId: 'owner',
      })
      await target.setRequestCharge(id, { amount: 20, currency: 'EUR' })
      return id
    }

    function printing(requestId: string, overrides: Partial<UsageEvent> = {}) {
      return usageEvent({ requestId, stage: 'printing', kind: 'use', amount: 100, unitPrice: 0.04, currency: 'EUR', ...overrides })
    }

    it('totals what a charged print used across every period', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([printing(id, { createdAt: october }), printing(id, { createdAt: november })])

      expect((await repository.chargedPrints('EUR'))[0].cost).toBeCloseTo(8)
    })

    it('says what a charged print was charged', async () => {
      const id = await chargedPrint()

      expect((await repository.chargedPrints('EUR'))[0]).toMatchObject({ requestId: id, charged: { amount: 20, currency: 'EUR' } })
    })

    it('dates a charged print by its latest usage', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([printing(id, { createdAt: october }), printing(id, { createdAt: november })])

      expect((await repository.chargedPrints('EUR'))[0].finishedAt).toBe(november)
    })

    it('leaves undone usage out of when a charged print finished', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([
        printing(id, { createdAt: october }),
        printing(id, { transactionId: 'later', createdAt: november }),
      ])
      await repository.undoUsageTransaction('later', november + 1)

      expect((await repository.chargedPrints('EUR'))[0].finishedAt).toBe(october)
    })

    it('leaves superseded usage out of when a charged print finished', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([
        printing(id, { createdAt: october }),
        printing(id, { transactionId: 'replaced', createdAt: november, undoneAt: november, supersededBy: 'plate' }),
      ])

      expect((await repository.chargedPrints('EUR'))[0].finishedAt).toBe(october)
    })

    it('leaves undone usage out of what a charged print used', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([
        printing(id, { createdAt: october }),
        printing(id, { transactionId: 'later', createdAt: november }),
      ])
      await repository.undoUsageTransaction('later', november + 1)

      expect((await repository.chargedPrints('EUR'))[0].cost).toBeCloseTo(4)
    })

    it('leaves usage in another currency out of what a charged print used', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([printing(id, { createdAt: october }), printing(id, { createdAt: november, currency: 'GBP' })])

      expect((await repository.chargedPrints('EUR'))[0].cost).toBeCloseTo(4)
    })

    it('leaves usage in another currency out of when a charged print finished', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([printing(id, { createdAt: october }), printing(id, { createdAt: november, currency: 'GBP' })])

      expect((await repository.chargedPrints('EUR'))[0].finishedAt).toBe(october)
    })

    it('dates a charged print by unpriced usage too', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([
        printing(id, { createdAt: october }),
        printing(id, { createdAt: november, unitPrice: undefined, currency: undefined }),
      ])

      expect((await repository.chargedPrints('EUR'))[0].finishedAt).toBe(november)
    })

    it('gives a charged print with no usage no finished date', async () => {
      await chargedPrint()

      expect((await repository.chargedPrints('EUR'))[0].finishedAt).toBeUndefined()
    })

    it('lists only prints with a charge', async () => {
      await repository.createRequest({ name: 'Free', fileName: 'free.stl', filePath: 'todo/free.stl', quantity: 1, ownerUserId: 'owner' })

      expect(await repository.chargedPrints('EUR')).toEqual([])
    })

    it('keeps charged prints within their workspace', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      await repository.appendUsageEvents([printing(id, { createdAt: october })])
      const secondary = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)

      expect(await secondary.chargedPrints('EUR')).toEqual([])
    })

    it('leaves another workspace’s usage of the same print id out of a charged print', async () => {
      await stock(repository, 'consumables', [ipa])
      const id = await chargedPrint()
      const secondary = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      await stock(secondary, 'consumables', [ipa])
      await secondary.appendUsageEvents([printing(id, { createdAt: november })])

      expect(await repository.chargedPrints('EUR')).toEqual([{ requestId: id, charged: { amount: 20, currency: 'EUR' }, cost: 0 }])
    })
  })

  it('journals asset migrations per workspace', async () => {
    const primary = await repository.scoped('test-workspace')
    const secondaryWorkspace = await repository.createWorkspace({ id: 'owner' }, 'Second farm')
    const secondary = await repository.scoped(secondaryWorkspace.id)

    await primary.recordAssetMigration('0001_stable_model_paths')
    await primary.recordAssetMigration('0001_stable_model_paths')

    expect(await primary.listAssetMigrations()).toEqual(['0001_stable_model_paths'])
    expect(await secondary.listAssetMigrations()).toEqual([])
  })

  it.skipIf(backend === 'postgres')('maintains integrity, exposes database information, and installs the auth limiter table', async () => {
    const maintenance = await repository.maintain()
    expect(maintenance.integrity).toBe('ok')
    expect(maintenance.checkedAt).toBeGreaterThan(0)
    expect(await repository.databaseInfo()).toMatchObject({ location: { kind: 'local', path: ':memory:', sizeBytes: 0 }, integrity: 'ok' })
    expect((await repository.database.get<{ journal_mode: string }>(drizzleSql`PRAGMA journal_mode`))?.journal_mode).toBe('memory')
    expect((await repository.database.get<{ synchronous: number }>(drizzleSql`PRAGMA synchronous`))?.synchronous).toBe(2)
    expect((await repository.database.get<{ foreign_keys: number }>(drizzleSql`PRAGMA foreign_keys`))?.foreign_keys).toBe(1)
    expect((await repository.database.get<{ timeout: number }>(drizzleSql`PRAGMA busy_timeout`))?.timeout).toBe(5000)
    expect(await repository.database.get(drizzleSql`SELECT name FROM sqlite_master WHERE type='table' AND name='rateLimit'`)).toEqual({
      name: 'rateLimit',
    })
  })

  it.skipIf(backend === 'postgres')('creates a consistent online backup', async () => {
    const temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-backup-'))
    const source = path.join(temporary, 'source.sqlite')
    const destination = path.join(temporary, 'backups', 'copy.sqlite')
    const persisted = await DrizzleRepository.open(source)
    try {
      await insertUser(persisted, { id: 'maker', name: 'Maker', email: 'maker@example.com' })
      const id = await persisted.createRequest({
        name: 'Backup probe',
        fileName: 'probe.stl',
        filePath: 'todo/probe.stl',
        quantity: 1,
        ownerUserId: 'maker',
      })
      await persisted.backup(destination)
      const copy = new Database(destination, { readonly: true })
      try {
        expect(copy.pragma('quick_check', { simple: true })).toBe('ok')
        expect(await copy.prepare('SELECT name FROM requests WHERE id=?').get(id)).toEqual({ name: 'Backup probe' })
      } finally {
        copy.close()
      }
      expect(await persisted.databaseInfo()).toMatchObject({ location: { kind: 'local', path: source }, integrity: 'ok' })
      const info = await persisted.databaseInfo()
      expect(info.location.kind === 'local' ? info.location.sizeBytes : 0).toBeGreaterThan(0)
      expect((await fs.promises.readdir(path.dirname(destination))).filter((file) => file.endsWith('.tmp'))).toEqual([])
    } finally {
      await persisted.close()
      await fs.promises.rm(temporary, { recursive: true, force: true })
    }
  })

  it('reads users and people from the better-auth user table', async () => {
    await repository.database.delete(user).run()
    await insertUser(repository, { id: 'u1', name: 'Maker', email: 'maker@example.com', color: '#fa0' })
    await insertUser(repository, { id: 'u2', name: 'Zed', email: 'zed@example.com', workspaceRole: 'admin' })
    expect(await repository.listUsers()).toEqual([
      { id: 'u2', email: 'zed@example.com', name: 'Zed', image: undefined, role: 'admin', workspaceRole: 'admin' },
      { id: 'u1', email: 'maker@example.com', name: 'Maker', image: undefined, role: 'requester', workspaceRole: 'member' },
    ])
    expect(await repository.listPeople()).toEqual([
      { id: 'u1', name: 'Maker', color: '#fa0' },
      { id: 'u2', name: 'Zed', color: undefined },
    ])
    expect(await repository.countUsers()).toBe(2)
  })

  it('lists a member whose stored role this release does not know as a requester, with the stored role kept', async () => {
    await repository.database.delete(user).run()
    await insertUser(repository, { id: 'u1', name: 'Maker', email: 'maker@example.com' })
    await repository.database
      .update(member)
      .set({ role: 'admin,member' as 'member' })
      .where(eq(member.userId, 'u1'))
      .run()

    expect(await repository.listUsers()).toEqual([expect.objectContaining({ id: 'u1', role: 'requester', workspaceRole: 'admin,member' })])
  })

  it('lists accounts independently of workspace membership', async () => {
    await repository.database.delete(user).run()
    await insertUser(repository, { id: 'member', name: 'Workspace Member', email: 'member@example.com' })
    const now = new Date()
    await repository.database
      .insert(user)
      .values({
        id: 'super-admin',
        name: 'Super Admin',
        email: 'admin@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        role: 'super_admin',
      })
      .run()
    const lastOnlineAt = new Date('2026-07-20T12:00:00.000Z')
    await repository.database
      .insert(session)
      .values([
        {
          id: 'member-session',
          token: 'member-token',
          userId: 'member',
          createdAt: lastOnlineAt,
          updatedAt: lastOnlineAt,
          expiresAt: new Date('2026-08-20T12:00:00.000Z'),
        },
        {
          id: 'impersonated-session',
          token: 'impersonated-token',
          userId: 'member',
          impersonatedBy: 'super-admin',
          createdAt: new Date('2026-07-21T12:00:00.000Z'),
          updatedAt: new Date('2026-07-21T12:00:00.000Z'),
          expiresAt: new Date('2026-08-21T12:00:00.000Z'),
        },
      ])
      .run()

    expect(await repository.listUsers()).toEqual([expect.objectContaining({ id: 'member', workspaceRole: 'member' })])
    expect(await repository.listAccounts()).toEqual([
      expect.objectContaining({
        id: 'super-admin',
        email: 'admin@example.com',
        name: 'Super Admin',
        image: undefined,
        role: 'super_admin',
        lastOnlineAt: undefined,
        workspaceCount: 0,
      }),
      expect.objectContaining({
        id: 'member',
        email: 'member@example.com',
        name: 'Workspace Member',
        image: undefined,
        role: 'requester',
        lastOnlineAt: lastOnlineAt.getTime(),
        workspaceCount: 1,
      }),
    ])
    expect(await repository.accountExists('ADMIN@EXAMPLE.COM')).toBe(true)
    expect(await repository.accountExists('missing@example.com')).toBe(false)
  })

  it('reports when each member was last active in the workspace', async () => {
    const secondary = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
    const at = Date.parse('2026-07-12T12:00:00.000Z')
    await repository.recordMemberActivity('maker', at)
    await secondary.recordMemberActivity('owner', at)

    expect(await repository.listMemberActivity()).toEqual([{ userId: 'maker', lastActiveAt: at }])
  })

  it('throttles member activity writes to one per hour', async () => {
    const at = Date.parse('2026-07-12T12:00:00.000Z')
    await repository.recordMemberActivity('maker', at)
    await repository.recordMemberActivity('maker', at + 59 * 60_000)

    expect(await repository.listMemberActivity()).toEqual([{ userId: 'maker', lastActiveAt: at }])
  })

  it('records member activity again once the stored value is over an hour old', async () => {
    const at = Date.parse('2026-07-12T12:00:00.000Z')
    await repository.recordMemberActivity('maker', at)
    await repository.recordMemberActivity('maker', at + 61 * 60_000)

    expect(await repository.listMemberActivity()).toEqual([{ userId: 'maker', lastActiveAt: at + 61 * 60_000 }])
  })

  it('summarizes every workspace for super-admin visibility', async () => {
    const created = await repository.createWorkspace({ id: 'owner' }, 'Second farm')
    const workspace = await repository.scoped(created.id)
    const requestId = await workspace.createRequest({
      name: 'Batch',
      fileName: 'batch.stl',
      filePath: 'todo/batch.stl',
      quantity: 3,
      ownerUserId: 'owner',
    })
    await workspace.setSetting('storageEncrypted', { encrypted: true })
    await stock(workspace, 'printers', [
      { id: 'active', name: 'Active', printType: 'resin' },
      { id: 'archived', name: 'Archived', printType: 'filament', archived: true },
    ])
    await repository.database
      .update(assetGenerationJobs)
      .set({ status: 'failed', error: 'preview failed' })
      .where(
        and(
          eq(assetGenerationJobs.workspaceId, created.id),
          eq(assetGenerationJobs.requestId, requestId),
          eq(assetGenerationJobs.stage, 'preview'),
        ),
      )
      .run()

    const result = (await repository.listAdminWorkspaces()).find((candidate) => candidate.id === created.id)

    expect(result).toMatchObject({
      id: created.id,
      name: 'Second farm',
      personal: false,
      owners: [{ id: 'owner', name: 'Owner', email: 'owner@example.com', image: undefined }],
      memberCount: 1,
      requestCount: 1,
      copyCount: 3,
      printerCount: 1,
      storageConfigured: true,
      activeJobCount: 2,
      failedJobCount: 1,
    })
    expect(result?.lastRequestAt).toEqual(expect.any(Number))
    expect(await repository.listAdminWorkspaces(created.id)).toEqual([expect.objectContaining({ id: created.id })])
  })

  it('provides safe account details for super admins', async () => {
    const now = new Date()
    await repository.database.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, 'owner')).run()
    await repository.database
      .insert(account)
      .values({
        id: 'owner-google',
        accountId: 'provider-account',
        providerId: 'google',
        userId: 'owner',
        createdAt: now,
        updatedAt: now,
      })
      .run()
    const created = await repository.createWorkspace({ id: 'owner' }, 'Managed farm')
    const workspace = await repository.scoped(created.id)
    expect(await workspace.claimManagedStorage('owner', 3)).toBe(true)
    await repository.database
      .insert(subscription)
      .values({ id: 'owner-plan', plan: 'supporter', referenceId: 'owner', status: 'active', createdAt: now, updatedAt: now })
      .run()

    expect((await repository.listAccounts()).find((candidate) => candidate.id === 'owner')).toMatchObject({
      plan: 'supporter',
      managedStorageUsedBytes: 0,
      managedStorageQuotaBytes: 25_000_000_000,
      managedStorageWorkspaceCount: 1,
    })
    expect(await repository.getAdminAccountDetails('owner')).toMatchObject({
      id: 'owner',
      plan: 'supporter',
      managedStorageUsedBytes: 0,
      managedStorageQuotaBytes: 25_000_000_000,
      managedStorageWorkspaceCount: 1,
      emailVerified: true,
      twoFactorEnabled: true,
      authProviders: ['google'],
      workspaces: expect.arrayContaining([expect.objectContaining({ id: created.id, role: 'owner' })]),
      managedStorage: { plan: 'supporter', usedBytes: 0, quotaBytes: 25_000_000_000 },
      subscription: { status: 'active', cancelAtPeriodEnd: false },
    })
    expect(await repository.getAdminAccountDetails('missing')).toBeUndefined()
  })

  it('isolates workspace requests, printers, invites, uploads, and members', async () => {
    const primary = await repository.scoped('test-workspace')
    const secondaryWorkspace = await repository.createWorkspace({ id: 'owner' }, 'Second farm')
    const secondary = await repository.scoped(secondaryWorkspace.id)
    const primaryRequest = await primary.createRequest({
      name: 'Primary model',
      fileName: 'primary.stl',
      filePath: 'todo/primary.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const secondaryRequest = await secondary.createRequest({
      name: 'Secondary model',
      fileName: 'secondary.stl',
      filePath: 'todo/secondary.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    await primary.setSetting('board', { privateRequests: true })
    await secondary.setSetting('board', { privateRequests: false })
    await stock(primary, 'printers', [{ id: 'primary-printer', name: 'Primary printer', printType: 'resin' }])
    await stock(secondary, 'printers', [{ id: 'secondary-printer', name: 'Secondary printer', printType: 'filament' }])
    await primary.createInvite({ id: 'primary-invite', tokenHash: 'primary-token', role: 'admin', expiresAt: Date.now() + 60_000 })
    await secondary.createInvite({
      id: 'secondary-invite',
      tokenHash: 'secondary-token',
      role: 'requester',
      expiresAt: Date.now() + 60_000,
    })
    await primary.createUploadSession('primary-upload', 'owner', Date.now() + 60_000, 3)
    await secondary.createUploadSession('secondary-upload', 'owner', Date.now() + 60_000, 3)
    await primary.setRequestsArchived([primaryRequest], Date.now())
    await secondary.setRequestsArchived([secondaryRequest], Date.now())

    expect(await primary.getRequest(primaryRequest)).toBeTruthy()
    expect(await primary.getRequest(secondaryRequest)).toBeUndefined()
    expect(await secondary.getRequest(primaryRequest)).toBeUndefined()
    expect(await secondary.getRequest(secondaryRequest)).toBeTruthy()
    expect((await primary.queryRequests()).requests).toEqual([])
    expect((await secondary.queryRequests({ filters: { archived: true } })).requests.map(({ id }) => id)).toEqual([secondaryRequest])
    await primary.setRequestsArchived([secondaryRequest], null)
    expect(await secondary.getRequest(secondaryRequest)).toMatchObject({ archivedAt: expect.any(Number) })
    expect(await primary.getRequest(primaryRequest)).toMatchObject({ archivedAt: expect.any(Number) })
    expect(await primary.getSetting('board')).toEqual({ privateRequests: true })
    expect(await secondary.getSetting('board')).toEqual({ privateRequests: false })
    expect(await primary.listInventory('printers')).toEqual([{ id: 'primary-printer', name: 'Primary printer', printType: 'resin' }])
    expect(await secondary.listInventory('printers')).toEqual([
      { id: 'secondary-printer', name: 'Secondary printer', printType: 'filament' },
    ])
    expect((await primary.listAssetGenerationJobs()).every((job) => job.requestId === primaryRequest)).toBe(true)
    expect((await secondary.listAssetGenerationJobs()).every((job) => job.requestId === secondaryRequest)).toBe(true)
    expect(await primary.listInvites()).toEqual([expect.objectContaining({ id: 'primary-invite' })])
    expect(await secondary.listInvites()).toEqual([expect.objectContaining({ id: 'secondary-invite' })])
    expect(await primary.findInvite('secondary-token')).toBeUndefined()
    expect(await secondary.findInvite('primary-token')).toBeUndefined()
    await expect(
      repository.database
        .insert(requestStatuses)
        .values({ workspaceId: 'test-workspace', requestId: secondaryRequest, statusId: 'forged', quantity: 1 })
        .run(),
    ).rejects.toThrow()
    expect(await primary.uploadIdsOwnedBy('owner')).toEqual(['primary-upload'])
    expect(await secondary.uploadIdsOwnedBy('owner')).toEqual(['secondary-upload'])
    expect(await secondary.listUsers()).toEqual([expect.objectContaining({ id: 'owner', workspaceRole: 'owner' })])
  })

  it('rejects cross-workspace operation and upload relationships', async () => {
    const primary = await repository.scoped('test-workspace')
    const secondaryWorkspace = await repository.createWorkspace({ id: 'owner' }, 'Second farm')
    const secondary = await repository.scoped(secondaryWorkspace.id)
    const requestId = await primary.createRequest({
      name: 'Primary model',
      fileName: 'primary.stl',
      filePath: 'todo/primary.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    await primary.createUploadSession('primary-upload', 'owner', Date.now() + 60_000, 3)
    await secondary.createUploadSession('secondary-upload', 'owner', Date.now() + 60_000, 3)

    await expect(secondary.beginOperation(crypto.randomUUID(), { kind: 'delete', requestId, assets: [] })).rejects.toThrow(
      expect.objectContaining({ status: 404 }),
    )
    await expect(
      secondary.beginUploadOperation(crypto.randomUUID(), {
        kind: 'upload',
        uploadId: 'primary-upload',
        ownerId: 'owner',
        requestId: crypto.randomUUID(),
        partPath: 'uploads/primary-upload.part',
        destinationPath: 'todo/model.stl',
        request: { name: 'Model', fileName: 'model.stl', quantity: 1, ownerUserId: 'owner' },
      }),
    ).rejects.toThrow(expect.objectContaining({ status: 404 }))
    await expect(
      repository.database
        .update(uploadSessions)
        .set({ completedRequestId: requestId })
        .where(and(eq(uploadSessions.workspaceId, secondaryWorkspace.id), eq(uploadSessions.id, 'secondary-upload')))
        .run(),
    ).rejects.toThrow()
  })

  it('rejects tag edits that reference another workspace', async () => {
    const primary = await repository.scoped('test-workspace')
    const secondaryWorkspace = await repository.createWorkspace({ id: 'owner' }, 'Second farm')
    const secondary = await repository.scoped(secondaryWorkspace.id)
    const primaryRequest = await primary.createRequest({
      name: 'Primary model',
      fileName: 'primary.stl',
      filePath: 'todo/primary.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const secondaryRequest = await secondary.createRequest({
      name: 'Secondary model',
      fileName: 'secondary.stl',
      filePath: 'todo/secondary.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const primaryTag = await primary.createGroup('Primary tag', 'todo', 'blue', [{ requestId: primaryRequest, count: 1 }])
    const secondaryTag = await secondary.createGroup('Secondary tag', 'todo', 'blue', [])

    await expect(
      secondary.updateCopyTags({
        addTagIds: [],
        removeTagIds: [primaryTag],
        items: [{ requestId: secondaryRequest, status: 'todo', count: 1 }],
      }),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      secondary.updateCopyTags({
        addTagIds: [secondaryTag],
        removeTagIds: [],
        items: [{ requestId: primaryRequest, status: 'todo', count: 1 }],
      }),
    ).rejects.toMatchObject({ status: 409 })
    expect([(await primary.getGroup(primaryTag))?.items.length, (await secondary.getGroup(secondaryTag))?.items]).toEqual([1, []])
  })

  it('adds and removes tags by the selected copy count', async () => {
    const id = await repository.createRequest({
      name: 'Stacked model',
      fileName: 'stacked.stl',
      filePath: 'todo/stacked.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    const kept = await repository.createGroup('Kept', 'todo', 'blue', [{ requestId: id, count: 2 }])
    const removed = await repository.createGroup('Removed', 'todo', 'green', [{ requestId: id, count: 3 }])
    const cleared = await repository.createGroup('Cleared', 'todo', 'amber', [{ requestId: id, count: 1 }])

    await repository.updateCopyTags({
      addTagIds: [kept],
      removeTagIds: [removed, cleared],
      items: [{ requestId: id, status: 'todo', count: 2 }],
    })

    const counts = await Promise.all([kept, removed, cleared].map(async (tag) => (await repository.getGroup(tag))?.items[0]?.count))
    expect(counts).toEqual([3, 1, undefined])
  })

  it('deletes untagged copies without removing tags from tagged copies in the stage', async () => {
    const id = await repository.createRequest({
      name: 'Partly tagged model',
      fileName: 'partly-tagged.stl',
      filePath: 'todo/partly-tagged.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    const tag = await repository.createGroup('Tagged', 'todo', 'blue', [{ requestId: id, count: 2 }])

    await repository.deleteCopiesBatch([{ id, status: 'todo', count: 1, deleteRequest: false }])

    expect([(await repository.getRequest(id))?.counts.todo, (await repository.getGroup(tag))?.items[0]?.count]).toEqual([2, 2])
  })

  it('logs every copy move and deletion of the prints changed since a time, for this workspace only', async () => {
    const print = (name: string) =>
      repository.createRequest({ name, fileName: `${name}.stl`, filePath: `todo/${name}.stl`, quantity: 4, ownerUserId: 'maker' })
    const changed = await print('changed')
    const earlier = await print('earlier')
    await repository.database.update(requests).set({ createdAt: 0 }).run()
    await repository.moveCopies({ id: changed, from: 'todo', to: 'in_progress', count: 2, movedAt: 2_000 })
    await repository.moveCopiesBatch([{ id: changed, from: 'in_progress', to: 'done', count: 1, movedAt: 3_000 }])
    await repository.deleteCopiesBatch([{ id: changed, status: 'todo', count: 1, deleteRequest: false }])
    await repository.moveCopies({ id: earlier, from: 'todo', to: 'done', count: 1, movedAt: 500 })
    const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
    const elsewhere = await other.createRequest({
      name: 'elsewhere',
      fileName: 'e.stl',
      filePath: 'todo/e.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    await other.moveCopies({ id: elsewhere, from: 'todo', to: 'done', count: 1, movedAt: 2_000 })

    expect(await repository.copyStageLogStart()).toBe(500)
    expect(await other.copyStageLogStart()).toBe(2_000)
    expect(await repository.copyStageHistory(1_000)).toEqual([
      { requestId: changed, from: 'todo', to: 'in_progress', copies: 2, at: 2_000 },
      { requestId: changed, from: 'in_progress', to: 'done', copies: 1, at: 3_000 },
      { requestId: changed, from: 'todo', copies: 1, at: expect.any(Number) },
    ])
  })

  it("keeps a deleted print's log, adding the copies it still had as deleted from their stages", async () => {
    const print = (name: string) =>
      repository.createRequest({ name, fileName: `${name}.stl`, filePath: `todo/${name}.stl`, quantity: 3, ownerUserId: 'maker' })
    const single = await print('single')
    const batch = await print('batch')
    await repository.moveCopies({ id: single, from: 'todo', to: 'done', count: 2, movedAt: 500 })
    await repository.moveCopies({ id: batch, from: 'todo', to: 'done', count: 3, movedAt: 600 })

    await repository.deleteRequest(single)
    await repository.deleteCopiesBatch([{ id: batch, status: 'done', count: 3, deleteRequest: true }])

    const history = await repository.copyStageHistory(0)
    const deleted = (id: string) =>
      history.filter((change) => change.requestId === id && !change.to).map(({ from, copies }) => ({ from, copies }))
    expect(deleted(single)).toEqual(
      expect.arrayContaining([
        { from: 'todo', copies: 1 },
        { from: 'done', copies: 2 },
      ]),
    )
    expect(deleted(single)).toHaveLength(2)
    expect(deleted(batch)).toEqual([{ from: 'done', copies: 3 }])
    expect(await repository.copyStageLogStart()).toBe(500)
  })

  it('logs copies cut from or added to the first stage by changing the quantity', async () => {
    const id = await repository.createRequest({
      name: 'cut',
      fileName: 'cut.stl',
      filePath: 'todo/cut.stl',
      quantity: 5,
      ownerUserId: 'maker',
    })
    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, movedAt: 500 })

    await repository.updateRequest(id, { quantity: 3 })
    await repository.updateRequest(id, { quantity: 6 })
    await repository.updateRequest(id, { name: 'renamed' })

    expect((await repository.copyStageHistory(0)).map(({ from, to, copies }) => ({ from, to, copies }))).toEqual([
      { from: 'todo', to: 'done', copies: 1 },
      { from: 'todo', to: undefined, copies: 2 },
      { from: undefined, to: 'todo', copies: 3 },
    ])
  })

  it('rejects a quantity change read before a concurrent move, and logs nothing', async () => {
    const id = await repository.createRequest({
      name: 'raced',
      fileName: 'raced.stl',
      filePath: 'todo/raced.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    const stale = await repository.getRequest(id)
    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 2, movedAt: 500 })
    const read = vi
      .spyOn(repository as unknown as { getRequestFrom: () => Promise<typeof stale> }, 'getRequestFrom')
      .mockResolvedValueOnce(stale)

    await expect(repository.updateRequest(id, { quantity: 2 })).rejects.toMatchObject({ reason: 'copiesMovedDuringQuantityChange' })
    read.mockRestore()

    expect(await repository.copyStageHistory(0)).toEqual([{ requestId: id, from: 'todo', to: 'done', copies: 2, at: 500 }])
    expect(await repository.getRequest(id)).toMatchObject({ quantity: 3, counts: { todo: 1, done: 2 } })
  })

  it('deletes a print and logs its copies together, so a failed delete keeps both', async () => {
    const id = await repository.createRequest({
      name: 'kept',
      fileName: 'kept.stl',
      filePath: 'todo/kept.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, movedAt: 500 })
    type Logger = { logCopyStageChange: (...args: unknown[]) => Promise<void> }
    const logger = repository as unknown as Logger
    const log = logger.logCopyStageChange.bind(repository)
    const spy = vi.spyOn(logger, 'logCopyStageChange').mockImplementationOnce(log).mockRejectedValueOnce(new Error('disk full'))

    await expect(repository.deleteRequest(id)).rejects.toThrow('disk full')
    spy.mockRestore()

    expect(await repository.copyStageHistory(0)).toEqual([{ requestId: id, from: 'todo', to: 'done', copies: 1, at: 500 }])
    expect(await repository.getRequest(id)).toMatchObject({ counts: { todo: 2, done: 1 } })
  })

  it("logs a change after the print's latest, so a move timed before a concurrent one or in the same millisecond replays after it", async () => {
    const id = await repository.createRequest({
      name: 'late',
      fileName: 'late.stl',
      filePath: 'todo/late.stl',
      quantity: 2,
      ownerUserId: 'maker',
    })
    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1, movedAt: 2_000 })
    await repository.moveCopies({ id, from: 'in_progress', to: 'done', count: 1, movedAt: 1_000 })
    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1, movedAt: 2_001 })

    expect((await repository.copyStageHistory(0)).map(({ from, at }) => ({ from, at }))).toEqual([
      { from: 'todo', at: 2_000 },
      { from: 'in_progress', at: 2_001 },
      { from: 'todo', at: 2_002 },
    ])
  })

  it('rejects deleting more untagged copies than the stage holds and keeps every copy', async () => {
    const id = await repository.createRequest({
      name: 'Mostly tagged model',
      fileName: 'mostly-tagged.stl',
      filePath: 'todo/mostly-tagged.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    const tag = await repository.createGroup('Tagged', 'todo', 'blue', [{ requestId: id, count: 2 }])

    await expect(repository.deleteCopiesBatch([{ id, status: 'todo', count: 2, deleteRequest: false }])).rejects.toMatchObject({
      status: 409,
    })
    expect([(await repository.getRequest(id))?.counts.todo, (await repository.getGroup(tag))?.items[0]?.count]).toEqual([3, 2])
  })

  it('rejects deleting a whole request as untagged copies while some carry tags', async () => {
    const id = await repository.createRequest({
      name: 'Tagged model',
      fileName: 'tagged.stl',
      filePath: 'todo/tagged.stl',
      quantity: 2,
      ownerUserId: 'maker',
    })
    await repository.createGroup('Tagged', 'todo', 'blue', [{ requestId: id, count: 1 }])

    await expect(repository.deleteCopiesBatch([{ id, status: 'todo', count: 2, deleteRequest: true }])).rejects.toMatchObject({
      status: 409,
    })
    expect((await repository.getRequest(id))?.counts.todo).toBe(2)
  })

  it('deletes tagged copies from only the stage of the deleted card', async () => {
    const id = await repository.createRequest({
      name: 'Spread model',
      fileName: 'spread.stl',
      filePath: 'todo/spread.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    const tag = await repository.createGroup('Spread', 'todo', 'blue', [{ requestId: id, count: 3 }])
    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 2, tagIds: [tag], filePath: 'todo/spread.stl' })

    await repository.deleteCopiesBatch([{ id, status: 'in_progress', count: 2, tagIds: [tag], deleteRequest: false }])

    expect((await repository.getGroup(tag))?.items).toMatchObject([{ status: 'todo', count: 1 }])
  })

  /** Two To do copies tagged A, one also tagged B and the other also C, so the board draws the cards {A, B} and {A, C}. */
  async function twoMultiTagCards() {
    const id = await repository.createRequest({
      name: 'Multi-tag model',
      fileName: 'multi-tag.stl',
      filePath: 'todo/multi-tag.stl',
      quantity: 3,
      ownerUserId: 'maker',
    })
    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1, filePath: 'todo/multi-tag.stl' })
    const a = await repository.createGroup('A', 'todo', 'blue', [{ requestId: id, count: 2 }])
    const b = await repository.createGroup('B', 'todo', 'green', [{ requestId: id, count: 1 }])
    const c = await repository.createGroup('C', 'todo', 'amber', [{ requestId: id, count: 1 }])
    const state = async () => [
      (await repository.getRequest(id))?.counts.todo,
      ...(await Promise.all([a, b, c].map(async (tagId) => (await repository.getGroup(tagId))?.items[0]?.count ?? 0))),
    ]
    /** Each stage's copy count and, by tag name, how many of its copies carry each tag. */
    const placement = async () => {
      const request = await repository.getRequest(id)
      const names = new Map<string, string>([
        [a, 'A'],
        [b, 'B'],
        [c, 'C'],
      ])
      const stages: Record<string, Record<string, number>> = {}
      for (const status of ['todo', 'in_progress', 'done']) stages[status] = { copies: request?.counts[status] ?? 0 }
      for (const tag of await repository.listGroups()) {
        for (const item of tag.items) stages[item.status][names.get(tag.id)!] = item.count
      }
      return stages
    }
    return { id, a, b, c, state, placement }
  }

  it('moves a multi-tag card with only the tags its copies carry', async () => {
    const { id, a, b, placement } = await twoMultiTagCards()

    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, tagIds: [b, a], filePath: 'todo/multi-tag.stl' })

    expect(await placement()).toEqual({ todo: { copies: 1, A: 1, C: 1 }, in_progress: { copies: 1 }, done: { copies: 1, A: 1, B: 1 } })
  })

  it('moves copies of no named card from the card with the fewest tags first', async () => {
    const id = await repository.createRequest({
      name: 'Two cards',
      fileName: 'two-cards.stl',
      filePath: 'todo/two-cards.stl',
      quantity: 2,
      ownerUserId: 'maker',
    })
    const a = await repository.createGroup('A', 'todo', 'blue', [{ requestId: id, count: 2 }])
    const b = await repository.createGroup('B', 'todo', 'green', [{ requestId: id, count: 1 }])

    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, filePath: 'todo/two-cards.stl' })

    expect(
      Object.fromEntries(
        (await repository.listGroups()).map(({ id: tagId, items }) => [
          tagId,
          Object.fromEntries(items.map(({ status, count: copies }) => [status, copies])),
        ]),
      ),
    ).toEqual({ [a]: { todo: 1, done: 1 }, [b]: { todo: 1 } })
  })

  it('moves two cards of the same print in one batch', async () => {
    const { id, a, b, c, placement } = await twoMultiTagCards()

    await repository.moveCopiesBatch([
      { id, from: 'todo', to: 'done', count: 1, tagIds: [a, b], filePath: 'todo/multi-tag.stl' },
      { id, from: 'todo', to: 'in_progress', count: 1, tagIds: [a, c], filePath: 'todo/multi-tag.stl' },
    ])

    expect(await placement()).toEqual({ todo: { copies: 0 }, in_progress: { copies: 2, A: 1, C: 1 }, done: { copies: 1, A: 1, B: 1 } })
  })

  it('rejects moving a card the stage no longer holds and keeps every copy in place', async () => {
    const { id, b, c, state } = await twoMultiTagCards()

    await expect(
      repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, tagIds: [b, c], filePath: 'todo/multi-tag.stl' }),
    ).rejects.toMatchObject({ status: 409 })
    expect(await state()).toEqual([2, 2, 1, 1])
  })

  it('rejects a batch whose cards together outnumber a card and moves nothing', async () => {
    const { id, a, b, state } = await twoMultiTagCards()

    await expect(
      repository.moveCopiesBatch([
        { id, from: 'todo', to: 'done', count: 1, tagIds: [a, b], filePath: 'todo/multi-tag.stl' },
        { id, from: 'todo', to: 'in_progress', count: 1, tagIds: [b, a], filePath: 'todo/multi-tag.stl' },
      ]),
    ).rejects.toMatchObject({ status: 409 })
    expect(await state()).toEqual([2, 2, 1, 1])
  })

  it('moves a whole tag with the other tags its copies carry', async () => {
    const { id, a, placement } = await twoMultiTagCards()

    await repository.moveGroup(a, 'todo', 'done', [{ id, from: 'todo', to: 'done', count: 2, filePath: 'todo/multi-tag.stl' }])

    expect(await placement()).toEqual({ todo: { copies: 0 }, in_progress: { copies: 1 }, done: { copies: 2, A: 2, B: 1, C: 1 } })
  })

  it('moves a whole tag without the copies of other cards that share its other tags', async () => {
    const { id, b, placement } = await twoMultiTagCards()

    await repository.moveGroup(b, 'todo', 'done', [{ id, from: 'todo', to: 'done', count: 1, filePath: 'todo/multi-tag.stl' }])

    expect(await placement()).toEqual({ todo: { copies: 1, A: 1, C: 1 }, in_progress: { copies: 1 }, done: { copies: 1, A: 1, B: 1 } })
  })

  it('deletes a multi-tag card and only the tags its copies carry', async () => {
    const { id, a, b, state } = await twoMultiTagCards()

    await repository.deleteCopiesBatch([{ id, status: 'todo', count: 1, tagIds: [a, b], deleteRequest: false }])

    expect(await state()).toEqual([1, 1, 0, 1])
  })

  it('deletes two cards of the same print in one stage together', async () => {
    const { id, a, b, c, state } = await twoMultiTagCards()

    await repository.deleteCopiesBatch([
      { id, status: 'todo', count: 1, tagIds: [a, b], deleteRequest: false },
      { id, status: 'todo', count: 1, tagIds: [a, c], deleteRequest: false },
    ])

    expect(await state()).toEqual([0, 0, 0, 0])
  })

  it('rejects deleting more copies than a multi-tag card holds and keeps every copy', async () => {
    const { id, a, b, state } = await twoMultiTagCards()

    await expect(
      repository.deleteCopiesBatch([{ id, status: 'todo', count: 2, tagIds: [a, b], deleteRequest: false }]),
    ).rejects.toMatchObject({ status: 409 })
    expect(await state()).toEqual([2, 2, 1, 1])
  })

  it('rejects a batch whose cards together outnumber the copies and keeps every copy', async () => {
    const { id, a, b, state } = await twoMultiTagCards()

    await expect(
      repository.deleteCopiesBatch([
        { id, status: 'todo', count: 1, tagIds: [a, b], deleteRequest: false },
        { id, status: 'todo', count: 1, tagIds: [b, a], deleteRequest: false },
      ]),
    ).rejects.toMatchObject({ status: 409 })
    expect(await state()).toEqual([2, 2, 1, 1])
  })

  it('rejects deleting copies with a set of tags no copy carries', async () => {
    const { id, b, c, state } = await twoMultiTagCards()

    await expect(
      repository.deleteCopiesBatch([{ id, status: 'todo', count: 1, tagIds: [b, c], deleteRequest: false }]),
    ).rejects.toMatchObject({ status: 409 })
    expect(await state()).toEqual([2, 2, 1, 1])
  })

  it('rejects deleting a request whose copies changed since the batch was planned', async () => {
    const { id, a, b, c } = await twoMultiTagCards()

    await expect(
      repository.deleteCopiesBatch([
        { id, status: 'todo', count: 1, tagIds: [a, b], deleteRequest: true },
        { id, status: 'todo', count: 1, tagIds: [a, c], deleteRequest: true },
      ]),
    ).rejects.toMatchObject({ status: 409 })
    expect((await repository.getRequest(id))?.quantity).toBe(3)
  })

  /** Runs `race` on fresh prints from two connections at once, returning each print's outcome and whether each side lost with 409. */
  async function raceTwice(
    setup: (index: number) => Promise<string>,
    race: (connection: DrizzleRepository, id: string) => Promise<unknown>,
    outcome: (id: string) => Promise<unknown>,
  ) {
    const other = await reopenRepository()
    const results = []
    for (let index = 0; index < 10; index++) {
      const id = await setup(index)
      const settled = await Promise.allSettled([race(repository, id), race(other, id)])
      results.push({
        outcome: await outcome(id),
        conflicts: settled.filter((result) => result.status === 'rejected' && result.reason?.status === 409).length,
      })
    }
    await other.close()
    return results
  }

  it('moves the same untagged card once when two moves race', async () => {
    const results = await raceTwice(
      async (index) =>
        await repository.createRequest({
          name: `Race ${index}`,
          fileName: `race-${index}.stl`,
          filePath: `todo/race-${index}.stl`,
          quantity: 1,
          ownerUserId: 'maker',
        }),
      async (connection, id) =>
        await connection.moveCopies({ id, from: 'todo', to: 'done', count: 1, tagIds: [], filePath: 'todo/race.stl' }),
      async (id) => {
        const { counts } = (await repository.getRequest(id))!
        return { todo: counts.todo, done: counts.done }
      },
    )

    expect(results).toEqual(Array.from({ length: 10 }, () => ({ outcome: { todo: 0, done: 1 }, conflicts: 1 })))
  })

  it('deletes the same untagged card once when two deletes race', async () => {
    const tags = new Map<string, string>()
    const results = await raceTwice(
      async (index) => {
        const id = await repository.createRequest({
          name: `Race ${index}`,
          fileName: `race-${index}.stl`,
          filePath: `todo/race-${index}.stl`,
          quantity: 3,
          ownerUserId: 'maker',
        })
        await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, filePath: `todo/race-${index}.stl` })
        tags.set(id, await repository.createGroup(`Race ${index}`, 'todo', 'blue', [{ requestId: id, count: 1 }]))
        return id
      },
      async (connection, id) => await connection.deleteCopiesBatch([{ id, status: 'todo', count: 1, tagIds: [], deleteRequest: false }]),
      async (id) => ({
        todo: (await repository.getRequest(id))?.counts.todo,
        tagged: (await repository.getGroup(tags.get(id)!))?.items[0]?.count,
      }),
    )

    expect(results).toEqual(Array.from({ length: 10 }, () => ({ outcome: { todo: 1, tagged: 1 }, conflicts: 1 })))
  })

  it('rejects renaming a tag to a name another tag uses', async () => {
    await repository.createGroup('Plate', 'todo', 'blue', [])
    const tag = await repository.createGroup('Batch', 'todo', 'green', [])

    await expect(repository.updateGroup(tag, { name: 'PLATE' })).rejects.toMatchObject({ status: 409 })
  })

  it('scopes tag name clashes to tags with the same parent', async () => {
    const parent = await repository.createGroup('Build plates', 'todo', 'green', [])
    await repository.createGroup('Plate', 'todo', 'blue', [], parent)
    const root = await repository.createGroup('PLATE', 'todo', 'blue', [])

    await expect(repository.updateGroup(root, { parentId: parent })).rejects.toMatchObject({ status: 409 })
  })

  it('creates one tag when concurrent creates use the same name', async () => {
    const others = await Promise.all([1, 2, 3].map(() => reopenRepository()))
    const repositories = [repository, ...others]

    await Promise.allSettled(Array.from({ length: 40 }, (_, index) => repositories[index % 4].createGroup('Race', 'todo', 'blue', [])))
    await Promise.all(others.map((other) => other.close()))

    expect((await repository.listGroups()).filter((group) => group.name === 'Race')).toHaveLength(1)
  })

  it('rejects moving a tag under its own descendant', async () => {
    const root = await repository.createGroup('Root', 'todo', 'blue', [])
    const child = await repository.createGroup('Child', 'todo', 'blue', [], root)

    await expect(repository.updateGroup(root, { parentId: child })).rejects.toMatchObject({ status: 409 })
  })

  it('moves a tag under a branch that already loops', async () => {
    const left = await repository.createGroup('Left', 'todo', 'blue', [])
    const right = await repository.createGroup('Right', 'todo', 'blue', [], left)
    const moved = await repository.createGroup('Moved', 'todo', 'blue', [])
    await repository.database.update(printGroups).set({ parentId: right }).where(eq(printGroups.id, left)).run()

    await repository.updateGroup(moved, { parentId: left })

    expect((await repository.getGroup(moved))?.parentId).toBe(left)
  })

  it('never creates a tag parent loop when concurrent moves cross', async () => {
    const others = await Promise.all([1, 2, 3].map(() => reopenRepository()))
    const pairs = await Promise.all(
      Array.from({ length: 10 }, async (_, index) => [
        await repository.createGroup(`Left ${index}`, 'todo', 'blue', []),
        await repository.createGroup(`Right ${index}`, 'todo', 'blue', []),
      ]),
    )

    await Promise.allSettled(
      pairs.flatMap(([left, right], index) => [
        others[index % 3].updateGroup(left, { parentId: right }),
        [repository, ...others][(index + 1) % 4].updateGroup(right, { parentId: left }),
      ]),
    )
    await Promise.all(others.map((other) => other.close()))

    const parents = new Map((await repository.listGroups()).map((group) => [group.id, group.parentId]))
    expect(pairs.filter(([left, right]) => parents.get(left) === right && parents.get(right) === left)).toEqual([])
  })

  it('keeps tags that already share a name editable', async () => {
    const parent = await repository.createGroup('Build plates', 'todo', 'green', [])
    const now = Date.now()
    await repository.database
      .insert(printGroups)
      .values(
        ['first', 'second'].map((id) => ({
          id,
          workspaceId: 'test-workspace',
          name: 'Plate',
          color: 'blue' as const,
          statusId: 'todo',
          createdAt: now,
          updatedAt: now,
        })),
      )
      .run()

    await repository.updateGroup('second', { name: 'Plate', color: 'violet', parentId: parent })

    expect(await repository.getGroup('second')).toMatchObject({ name: 'Plate', color: 'violet', parentId: parent })
  })

  it('allows matching workspace names for any owner', async () => {
    const first = await repository.createWorkspace({ id: 'owner' }, 'Test farm')
    const second = await repository.createWorkspace({ id: 'other' }, 'test farm')
    const third = await repository.createWorkspace({ id: 'owner' }, 'Test farm')

    expect(first.slug).toBe('test-farm')
    expect(second.slug).toBe('test-farm-2')
    expect(third.slug).toBe('test-farm-3')
  })

  it('atomically limits the number of workspaces an account owns', async () => {
    await repository.createWorkspace({ id: 'owner' }, 'First', {}, 3)
    await repository.createWorkspace({ id: 'owner' }, 'Second', {}, 3)

    const created = await Promise.allSettled([
      repository.createWorkspace({ id: 'owner' }, 'Third', {}, 3),
      repository.createWorkspace({ id: 'owner' }, 'Fourth', {}, 3),
    ])

    expect(created.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  })

  it('provisions one personal workspace for a user without memberships', async () => {
    const now = new Date()
    await repository.database
      .insert(user)
      .values({
        id: 'personal-owner',
        name: 'Personal Owner',
        email: 'personal@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        role: 'requester',
      })
      .run()
    const previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const first = await repository.ensurePersonalWorkspace({ id: 'personal-owner', name: 'Personal Owner' })
      const second = await repository.ensurePersonalWorkspace({ id: 'personal-owner', name: 'Personal Owner' })

      expect(second).toEqual(first)
      expect(await repository.listWorkspacesForUser('personal-owner')).toEqual([expect.objectContaining({ id: first!.id, role: 'owner' })])
    } finally {
      process.env.NODE_ENV = previousNodeEnv
    }
  })

  it('does not provision a personal workspace for an existing member', async () => {
    expect(await repository.ensurePersonalWorkspace({ id: 'maker', name: 'Maker' })).toBeUndefined()
  })

  it('lets an existing matching account accept an emailed invite exactly once', async () => {
    const now = new Date()
    await repository.database
      .insert(user)
      .values({
        id: 'invitee',
        name: 'Invitee',
        email: 'invitee@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        role: 'requester',
      })
      .run()
    await repository.createInvite({
      id: 'emailed-invite',
      tokenHash: 'emailed-token',
      role: 'admin',
      recipientEmail: 'invitee@example.com',
      expiresAt: Date.now() + 60_000,
    })

    expect(await repository.acceptInviteForUser('emailed-token', Date.now(), { id: 'invitee', email: 'invitee@example.com' })).toBeTruthy()
    expect(
      await repository.acceptInviteForUser('emailed-token', Date.now(), { id: 'invitee', email: 'invitee@example.com' }),
    ).toBeUndefined()
    expect(await repository.workspaceSlugForInvite('emailed-token', Date.now())).toBe('test-workspace')
    expect(await repository.listWorkspacesForUser('invitee')).toEqual([expect.objectContaining({ id: 'test-workspace', role: 'admin' })])
  })

  it('keeps an emailed invite usable after the wrong account tries to accept it', async () => {
    const expiresAt = Date.now() + 60_000
    await repository.createInvite({
      id: 'bound-invite',
      tokenHash: 'bound-token',
      role: 'requester',
      recipientEmail: 'right@example.com',
      expiresAt,
    })

    await expect(
      repository.acceptInviteForUser('bound-token', Date.now(), { id: 'wrong-user', email: 'wrong@example.com' }),
    ).rejects.toThrow(expect.objectContaining({ status: 403 }))
    expect(await repository.findInvite('bound-token')).toMatchObject({ usedAt: undefined })
    expect(await repository.workspaceSlugForInvite('bound-token', Date.now())).toBe('test-workspace')
  })

  it('persists operation state transitions with the associated metadata commit', async () => {
    const id = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const operationId = crypto.randomUUID()
    await repository.beginOperation(operationId, {
      kind: 'move',
      requestId: id,
      fromStatus: 'todo',
      toStatus: 'done',
      count: 1,
      sourcePath: 'todo/gear.stl',
      destinationPath: 'done/gear.stl',
    })
    await repository.markOperationAssetsMoved(operationId)
    await repository.completeMoveOperation(operationId, { id, from: 'todo', to: 'done', count: 1, filePath: 'done/gear.stl' })
    expect(await repository.getRequest(id)).toMatchObject({ counts: { todo: 0, done: 1 }, filePath: 'done/gear.stl' })
    expect(await repository.listOperations()).toMatchObject([{ id: operationId, state: 'committed' }])
    await repository.finishOperation(operationId)
    expect(await repository.listOperations()).toHaveLength(0)
  })

  it('preserves requester priority when moving between statuses', async () => {
    const id = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.reorderRequest(id, 4)
    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1, filePath: 'in-progress/gear.stl', order: 4 })
    await repository.moveCopies({ id, from: 'in_progress', to: 'todo', count: 1, filePath: 'todo/gear.stl', order: 2 })
    await repository.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1, filePath: 'in-progress/gear.stl', order: 9 })
    expect((await repository.getRequest(id))?.orders).toMatchObject({ todo: 4, in_progress: 4 })
  })

  it('tracks when a request most recently entered the completed status', async () => {
    const id = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })

    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, filePath: 'done/gear.stl', movedAt: 100 })
    expect((await repository.getRequest(id))?.completedAt).toBe(100)
    await repository.moveCopies({ id, from: 'done', to: 'todo', count: 1, filePath: 'todo/gear.stl', movedAt: 200 })
    expect((await repository.getRequest(id))?.completedAt).toBeUndefined()
    await repository.moveCopies({ id, from: 'todo', to: 'done', count: 1, filePath: 'done/gear.stl', movedAt: 300 })
    expect((await repository.getRequest(id))?.completedAt).toBe(300)
  })

  it.skipIf(backend === 'postgres')('records every migration for fresh databases', async () => {
    const database = createDatabase(':memory:')
    const migrated = await DrizzleRepository.create(database)

    expect(await database.get(drizzleSql`SELECT count(*) count FROM __drizzle_migrations`)).toEqual({ count: 79 })
    await migrated.close()
  })

  describe('push devices', () => {
    async function signedIn(userId: string, sessionId: string, expiresAt: Date) {
      const now = new Date()
      await repository.database
        .insert(session)
        .values({ id: sessionId, token: `${sessionId}-token`, userId, createdAt: now, updatedAt: now, expiresAt })
        .run()
    }
    const live = new Date(Date.now() + 86_400_000)

    it('moves a token to the account that registered it last', async () => {
      await signedIn('owner', 'owner-phone', live)
      await signedIn('other', 'other-phone', live)
      await repository.registerPushDevice({ token: 'ExponentPushToken[shared]', userId: 'owner', sessionId: 'owner-phone' }, 1)
      await repository.registerPushDevice({ token: 'ExponentPushToken[shared]', userId: 'other', sessionId: 'other-phone' }, 2)

      expect(await repository.pushTokens('owner')).toEqual([])
      expect(await repository.pushTokens('other')).toEqual(['ExponentPushToken[shared]'])
    })

    it('keeps an account’s most recently seen devices', async () => {
      await signedIn('owner', 'owner-phone', live)
      for (let index = 0; index <= PUSH_DEVICES_PER_USER; index += 1) {
        await repository.registerPushDevice({ token: `ExponentPushToken[${index}]`, userId: 'owner', sessionId: 'owner-phone' }, index)
      }

      const tokens = await repository.pushTokens('owner')
      expect(tokens).toHaveLength(PUSH_DEVICES_PER_USER)
      expect(tokens).not.toContain('ExponentPushToken[0]')
    })

    it('stops sending to a device whose session lapsed unused', async () => {
      await signedIn('owner', 'owner-phone', live)
      await signedIn('owner', 'owner-old-phone', new Date(Date.now() - 1_000))
      await repository.registerPushDevice({ token: 'ExponentPushToken[phone]', userId: 'owner', sessionId: 'owner-phone' }, 1)
      await repository.registerPushDevice({ token: 'ExponentPushToken[old]', userId: 'owner', sessionId: 'owner-old-phone' }, 2)

      expect(await repository.pushTokens('owner')).toEqual(['ExponentPushToken[phone]'])
    })
  })

  it('lists inventory in the order it was added, archived items included', async () => {
    await stock(repository, 'consumables', [
      { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 },
      { id: 'black', kind: 'resin', name: 'Black', pricePerLitre: 32, densityGramsPerMl: 1.1, archived: true },
    ])
    await stock(repository, 'consumables', [{ id: 'clear', kind: 'resin', name: 'Clear', pricePerLitre: 35, densityGramsPerMl: 1.1 }])

    expect((await repository.listInventory('consumables')).map(({ id, archived }) => ({ id, archived }))).toEqual([
      { id: 'grey', archived: undefined },
      { id: 'black', archived: true },
      { id: 'clear', archived: undefined },
    ])
  })

  it('keeps a printer’s purchase date', async () => {
    await stock(repository, 'printers', [{ id: 'saturn', name: 'Saturn', printType: 'resin', purchasedOn: '2025-03-14' }])

    expect((await repository.listInventory('printers'))[0].purchasedOn).toBe('2025-03-14')
  })

  it('keeps a printer’s pinned rate, and clears it', async () => {
    const printer = { id: 'x1', name: 'X1', printType: 'filament' as const }
    await stock(repository, 'printers', [{ ...printer, pinnedGramsPerHour: 95.5 }])
    expect((await repository.listInventory('printers'))[0].pinnedGramsPerHour).toBe(95.5)

    await repository.changeInventory('printers', (items) => items.map((item) => ({ ...item, pinnedGramsPerHour: undefined })))

    expect((await repository.listInventory('printers'))[0].pinnedGramsPerHour).toBeUndefined()
  })

  it('keeps a piece of equipment’s purchase date', async () => {
    await stock(repository, 'equipment', [
      {
        id: 'wash',
        name: 'Wash',
        kind: 'wash',
        stage: 'finishing',
        powerWatts: 50,
        minutesPerUse: 10,
        supplies: [],
        purchasedOn: '2024-06-01',
      },
    ])

    expect((await repository.listInventory('equipment'))[0].purchasedOn).toBe('2024-06-01')
  })

  it('keeps the catalogue supply a supply was added from', async () => {
    await stock(repository, 'consumables', [{ ...ipa, supplyPresetId: 'supply-isopropyl-alcohol' }])

    expect(await repository.listInventory('consumables')).toEqual([{ ...ipa, supplyPresetId: 'supply-isopropyl-alcohol' }])
  })

  it('keeps edits to different items made at the same time', async () => {
    await stock(repository, 'printers', [
      { id: 'saturn', name: 'Saturn', printType: 'resin' },
      { id: 'mk4', name: 'MK4', printType: 'filament' },
    ])
    const rename = (id: string, name: string) =>
      repository.changeInventory('printers', (items) => items.map((item) => (item.id === id ? { ...item, name } : item)))

    await Promise.all([rename('saturn', 'Saturn bay 1'), rename('mk4', 'MK4 bay 2')])

    expect((await repository.listInventory('printers')).map(({ name }) => name)).toEqual(['Saturn bay 1', 'MK4 bay 2'])
  })

  it('changes a store and what it sells together', async () => {
    await stock(repository, 'stores', [{ id: 'amazon', name: 'Amazon US' }])
    await stock(repository, 'consumables', [{ ...ipa, storeId: 'amazon' }])

    await repository.changeStores((stores, consumables) => ({
      stores: stores.map((store) => ({ ...store, currency: 'USD', exchangeRate: 0.9, exchangeRateCurrency: 'EUR' })),
      consumables: consumables.map((item) => ({ ...item, price: 11 }) as Consumable),
    }))

    expect([await repository.listInventory('stores'), (await repository.listInventory('consumables'))[0]]).toEqual([
      [{ id: 'amazon', name: 'Amazon US', currency: 'USD', exchangeRate: 0.9, exchangeRateCurrency: 'EUR' }],
      { ...ipa, storeId: 'amazon', price: 11 },
    ])
  })

  it('reprices what a deleted store sold as it leaves the store', async () => {
    await stock(repository, 'stores', [{ id: 'amazon', name: 'Amazon US', archived: true }])
    await stock(repository, 'consumables', [{ ...ipa, storeId: 'amazon' }])

    await repository.deleteInventoryItem(
      'stores',
      'amazon',
      () => {},
      (item) => ({ ...item, price: 9 }) as Consumable,
    )

    expect((await repository.listInventory('consumables'))[0]).toEqual({ ...ipa, price: 9 })
  })

  it('refuses a change that drops an item rather than archiving it', async () => {
    await stock(repository, 'equipment', [
      { id: 'wash', name: 'Wash', kind: 'wash', stage: 'finishing', powerWatts: 50, minutesPerUse: 10, supplies: [] },
    ])

    await expect(repository.changeInventory('equipment', () => [])).rejects.toThrow('archived, never removed')
    expect(await repository.listInventory('equipment')).toHaveLength(1)
  })

  it('archives a printer without changing its request history', async () => {
    const printer: PrinterProfile = { id: 'retired-filament', name: 'Retired filament printer', printType: 'filament' }
    await stock(repository, 'printers', [printer])
    const request = await repository.createRequest({
      name: 'Assigned model',
      fileName: 'assigned.stl',
      filePath: 'todo/assigned.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: printer.id,
    })

    await repository.changeInventory('printers', (items) => items.map((item) => ({ ...item, archived: true })))

    expect(await repository.getRequest(request)).toMatchObject({ printerId: printer.id, requestedPrintType: undefined })
    expect(await repository.listInventory('printers')).toEqual([{ ...printer, archived: true }])
  })

  it('restores an archived printer', async () => {
    const printer: PrinterProfile = { id: 'archived', name: 'Archived', printType: 'resin', archived: true }
    await stock(repository, 'printers', [printer])

    await repository.changeInventory('printers', (items) => items.map((item) => ({ ...item, archived: undefined })))

    expect(await repository.listInventory('printers')).toEqual([{ id: printer.id, name: printer.name, printType: printer.printType }])
  })

  it('rejects a print assigned to a printer the workspace does not have', async () => {
    await expect(
      repository.createRequest({
        name: 'Misassigned model',
        fileName: 'misassigned.stl',
        filePath: 'todo/misassigned.stl',
        quantity: 1,
        ownerUserId: 'maker',
        printerId: 'missing',
      }),
    ).rejects.toThrow()
  })

  it('rejects usage of a consumable the workspace does not have', async () => {
    await expect(
      repository.appendUsageEvents([
        { id: 'use', transactionId: 'use', stage: 'stock', kind: 'restock', consumableId: 'missing', amount: 1, unit: 'ml', createdAt: 0 },
      ]),
    ).rejects.toThrow()
  })

  it('lets two workspaces keep items with the same ID', async () => {
    const second = await repository.scoped((await repository.createWorkspace({ id: 'maker' }, 'Second farm')).id)
    await stock(repository, 'printers', [{ id: 'bay-1', name: 'Saturn', printType: 'resin' }])
    await stock(second, 'printers', [{ id: 'bay-1', name: 'MK4', printType: 'filament' }])

    expect([(await repository.listInventory('printers'))[0].name, (await second.listInventory('printers'))[0].name]).toEqual([
      'Saturn',
      'MK4',
    ])
  })

  it('does not assign existing pooled requests when a printer is added', async () => {
    const request = await repository.createRequest({
      name: 'Pooled model',
      fileName: 'pooled.stl',
      filePath: 'todo/pooled.stl',
      quantity: 1,
      ownerUserId: 'maker',
      requestedPrintType: 'resin',
    })

    await stock(repository, 'printers', [{ id: 'small', name: 'Small', printType: 'resin', widthMm: 100, depthMm: 100 }])

    expect(await repository.getRequest(request)).toMatchObject({ printerId: undefined, requestedPrintType: 'resin' })
  })

  it('stores the catalogue model a printer is named after', async () => {
    await stock(repository, 'printers', [{ id: 'mars-2', name: 'Elegoo Mars 2', printType: 'resin', widthMm: 100, depthMm: 100 }])

    expect((await repository.listInventory('printers'))[0]?.presetId).toBe('resin-elegoo-mars-2')
  })

  it('does not assign measured pooled requests when printers are added', async () => {
    const request = await repository.createRequest({
      name: 'Large pooled model',
      fileName: 'large-pooled.stl',
      filePath: 'todo/large-pooled.stl',
      quantity: 1,
      ownerUserId: 'maker',
      requestedPrintType: 'resin',
    })
    await repository.setModelDimensions(request, { widthMm: 150, depthMm: 80, heightMm: 120 })

    await stock(repository, 'printers', [
      { id: 'small', name: 'Small', printType: 'resin', widthMm: 100, depthMm: 100, heightMm: 100 },
      { id: 'large', name: 'Large', printType: 'resin', widthMm: 200, depthMm: 200, heightMm: 200 },
    ])

    expect(await repository.getRequest(request)).toMatchObject({ printerId: undefined, requestedPrintType: 'resin' })
  })

  it('shortens workspace names longer than the workspace name limit when the repository starts', async () => {
    const workspaceId = 'test-workspace'
    await repository.database
      .update(organization)
      .set({ name: `${'L'.repeat(100)}'s workspace` })
      .where(eq(organization.id, workspaceId))
      .run()

    const reopened = await reopenRepository()

    expect((await repository.workspaceById(workspaceId))?.name).toBe('L'.repeat(MAX_WORKSPACE_NAME_LENGTH))
    await reopened.close()
  })

  it('backfills existing pooled requests when the repository starts', async () => {
    await stock(repository, 'printers', [
      { id: 'small', name: 'Small', printType: 'resin', widthMm: 100, depthMm: 100 },
      { id: 'large', name: 'Large', printType: 'resin', widthMm: 200, depthMm: 200 },
    ])
    for (const printerId of ['small', 'large']) {
      await repository.createRequest({
        name: `${printerId} workload`,
        fileName: `${printerId}.stl`,
        filePath: `todo/${printerId}.stl`,
        quantity: 1,
        ownerUserId: 'maker',
        printerId,
      })
    }
    const pooled = await repository.createRequest({
      name: 'Existing pooled model',
      fileName: 'existing-pooled.stl',
      filePath: 'todo/existing-pooled.stl',
      quantity: 1,
      ownerUserId: 'maker',
      requestedPrintType: 'resin',
    })

    const reopened = await reopenRepository()

    expect(await repository.getRequest(pooled)).toMatchObject({ printerId: 'large', requestedPrintType: undefined })
    await reopened.close()
  })

  it('does not rewrite unchanged automatic printer assignments when the repository reopens', async () => {
    await stock(repository, 'printers', [{ id: 'small', name: 'Small', printType: 'resin' }])
    const request = await repository.createRequest({
      name: 'Already assigned model',
      fileName: 'already-assigned.stl',
      filePath: 'todo/already-assigned.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
      automaticPrinterAssignment: true,
    })
    await repository.database.update(requests).set({ updatedAt: 123 }).where(eq(requests.id, request)).run()

    const reopened = await reopenRepository()

    expect(await repository.getRequest(request)).toMatchObject({ printerId: 'small', updatedAt: 123 })
    await reopened.close()
  })

  it('repairs stale automatic printer assignments when the repository reopens', async () => {
    await stock(repository, 'printers', [
      { id: 'small', name: 'Small', printType: 'resin' },
      { id: 'large', name: 'Large', printType: 'resin' },
    ])
    await repository.createRequest({
      name: 'Small printer workload',
      fileName: 'small-workload.stl',
      filePath: 'todo/small-workload.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
    })
    const request = await repository.createRequest({
      name: 'Stale assignment',
      fileName: 'stale-assignment.stl',
      filePath: 'todo/stale-assignment.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
      automaticPrinterAssignment: true,
    })
    await repository.database.update(requests).set({ updatedAt: 123 }).where(eq(requests.id, request)).run()

    const reopened = await reopenRepository()

    expect(await repository.getRequest(request)).toMatchObject({ printerId: 'large' })
    expect((await repository.getRequest(request))?.updatedAt).not.toBe(123)
    await reopened.close()
  })

  it('leaves prints unassigned when the repository reopens in a workspace that assigns printers by hand', async () => {
    await stock(repository, 'printers', [{ id: 'small', name: 'Small', printType: 'resin' }])
    await repository.setSetting('board', { manualPrinterAssignment: true })
    const pooled = await repository.createRequest({
      name: 'Waiting for a printer',
      fileName: 'waiting.stl',
      filePath: 'todo/waiting.stl',
      quantity: 1,
      ownerUserId: 'maker',
      requestedPrintType: 'resin',
    })

    const reopened = await reopenRepository()

    expect(await repository.getRequest(pooled)).toMatchObject({ printerId: undefined, requestedPrintType: 'resin' })
    await reopened.close()
  })

  it('keeps an archived automatic assignment when the repository reopens', async () => {
    await stock(repository, 'printers', [
      { id: 'small', name: 'Small', printType: 'resin' },
      { id: 'large', name: 'Large', printType: 'resin' },
    ])
    await repository.createRequest({
      name: 'Small printer workload',
      fileName: 'small-workload.stl',
      filePath: 'todo/small-workload.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
    })
    const archived = await repository.createRequest({
      name: 'Printed last month',
      fileName: 'printed-last-month.stl',
      filePath: 'todo/printed-last-month.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
      automaticPrinterAssignment: true,
    })
    await repository.database.update(requests).set({ archivedAt: 123 }).where(eq(requests.id, archived)).run()

    const reopened = await reopenRepository()

    expect(await repository.getRequest(archived)).toMatchObject({ printerId: 'small' })
    await reopened.close()
  })

  it('keeps the automatic assignment of a print whose copies are all ready when the repository reopens', async () => {
    await stock(repository, 'printers', [
      { id: 'small', name: 'Small', printType: 'resin' },
      { id: 'large', name: 'Large', printType: 'resin' },
    ])
    await repository.createRequest({
      name: 'Small printer workload',
      fileName: 'small-workload.stl',
      filePath: 'todo/small-workload.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
    })
    const printed = await repository.createRequest({
      name: 'Printed and ready',
      fileName: 'printed-and-ready.stl',
      filePath: 'todo/printed-and-ready.stl',
      quantity: 1,
      ownerUserId: 'maker',
      printerId: 'small',
      automaticPrinterAssignment: true,
    })
    await repository.database
      .update(requestStatuses)
      .set({ quantity: 0 })
      .where(and(eq(requestStatuses.requestId, printed), eq(requestStatuses.statusId, 'todo')))
      .run()
    await repository.database
      .update(requestStatuses)
      .set({ quantity: 1 })
      .where(and(eq(requestStatuses.requestId, printed), eq(requestStatuses.statusId, 'done')))
      .run()

    const reopened = await reopenRepository()

    expect(await repository.getRequest(printed)).toMatchObject({ printerId: 'small' })
    await reopened.close()
  })

  it('reconciles added statuses and rejects removed statuses that contain copies', async () => {
    const id = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.database
      .delete(requestStatuses)
      .where(
        and(eq(requestStatuses.workspaceId, 'test-workspace'), eq(requestStatuses.requestId, id), eq(requestStatuses.statusId, 'up_next')),
      )
      .run()
    await repository.reconcileWorkflow()
    expect((await repository.getRequest(id))?.counts.up_next).toBe(0)
    await repository.database
      .insert(requestStatuses)
      .values({ workspaceId: 'test-workspace', requestId: id, statusId: 'retired', quantity: 1 })
      .run()
    await expect(repository.reconcileWorkflow()).rejects.toThrow('still has copies')
  })

  it('persists incomplete-upload ownership, quotas, and completion receipts', async () => {
    const expires = Date.now() + 60_000
    expect(await repository.hasActiveUploads(Date.now())).toBe(false)
    expect(await repository.createUploadSession('persisted-upload-id', 'owner', expires, 3)).toEqual({ fresh: true })
    expect(await repository.reserveUpload('persisted-upload-id', 'owner', 60, expires, { count: 2, bytes: 100 })).toBe(true)
    expect(await repository.hasActiveUploads(Date.now())).toBe(true)
    await repository.createUploadSession('second-upload-id', 'owner', expires, 3)
    expect(await repository.reserveUpload('second-upload-id', 'owner', 41, expires, { count: 2, bytes: 100 })).toBe(false)
    await expect(repository.createUploadSession('persisted-upload-id', 'attacker', expires, 3)).rejects.toThrow(
      expect.objectContaining({ status: 409 }),
    )
    await expect(repository.database.delete(user).where(eq(user.id, 'owner')).run()).rejects.toThrow()
  })

  it('enforces a shared incomplete upload quota across managed workspaces', async () => {
    const expires = Date.now() + 60_000
    await repository.claimManagedStorage('owner', 3)
    await repository.createUploadSession('first-workspace-upload', 'owner', expires, 3)
    expect(
      await repository.reserveUpload('first-workspace-upload', 'owner', 60, expires, { count: 3, bytes: 100, managedBytes: 100 }),
    ).toBe(true)
    const second = await repository.createWorkspace({ id: 'owner' }, 'Second managed workspace')
    const scoped = await repository.scoped(second.id)
    await scoped.claimManagedStorage('owner', 3)
    await scoped.createUploadSession('second-workspace-upload', 'owner', expires, 3)
    expect(await scoped.reserveUpload('second-workspace-upload', 'owner', 41, expires, { count: 3, bytes: 100, managedBytes: 100 })).toBe(
      false,
    )
  })

  it('atomically reserves managed asset capacity', async () => {
    await repository.claimManagedStorage('owner', 3)
    await repository.reconcileManagedStorageUsage(0)
    const accepted = await Promise.all([repository.reserveManagedAssetBytes(60, 100), repository.reserveManagedAssetBytes(60, 100)])
    expect(accepted.filter(Boolean)).toHaveLength(1)
  })

  it('resolves the largest active managed storage plan for an account', async () => {
    const now = new Date()
    await repository.database
      .insert(subscription)
      .values([
        { id: 'inactive', plan: 'pro', referenceId: 'owner', status: 'canceled', createdAt: now, updatedAt: now },
        { id: 'active', plan: 'supporter', referenceId: 'owner', status: 'active', createdAt: now, updatedAt: now },
      ])
      .run()

    expect(await repository.managedStoragePlan('owner')).toBe('supporter')
  })

  it('defaults subscription timestamps when Better Auth omits them', async () => {
    await repository.database.insert(subscription).values({ id: 'pending', plan: 'supporter', referenceId: 'owner' }).run()

    const stored = await repository.database.select().from(subscription).where(eq(subscription.id, 'pending')).get()
    expect({ createdAt: stored?.createdAt instanceof Date, updatedAt: stored?.updatedAt instanceof Date }).toEqual({
      createdAt: true,
      updatedAt: true,
    })
  })

  it('atomically reserves managed capacity across workspaces', async () => {
    await repository.claimManagedStorage('owner', 3)
    await repository.reconcileManagedStorageUsage(0)
    const second = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second managed workspace')).id)
    await second.claimManagedStorage('owner', 3)
    await second.reconcileManagedStorageUsage(0)

    const accepted = await Promise.all([repository.reserveManagedAssetBytes(60, 100), second.reserveManagedAssetBytes(60, 100)])

    expect(accepted.filter(Boolean)).toHaveLength(1)
  })

  it('refuses to convert released bytes after upload expiry', async () => {
    await repository.claimManagedStorage('owner', 3)
    await repository.createUploadSession('expired-upload', 'owner', Date.now() + 60_000, 3)
    await repository.reserveUpload('expired-upload', 'owner', 60, Date.now() - 1, { count: 3, bytes: 100, managedBytes: 100 })
    await expect(repository.beginManagedUploadFinalize('expired-upload')).rejects.toMatchObject({ status: 409 })
  })

  it('keeps an already converted upload reservation through expiry', async () => {
    const expired = Date.now() - 1
    await repository.claimManagedStorage('owner', 3)
    await repository.createUploadSession('finalizing-upload', 'owner', expired, 3)
    await repository.reserveUpload('finalizing-upload', 'owner', 60, Date.now() + 60_000, {
      count: 3,
      bytes: 100,
      managedBytes: 100,
    })
    expect(await repository.beginManagedUploadFinalize('finalizing-upload')).toBe(60)
    await repository.database.update(uploadSessions).set({ expiresAt: expired }).where(eq(uploadSessions.id, 'finalizing-upload')).run()
    expect(await repository.expireUploads(Date.now())).toEqual([])
    expect(await repository.activeUploadIds(Date.now())).toContain('finalizing-upload')
    expect(await repository.beginManagedUploadFinalize('finalizing-upload')).toBe(60)
    await repository.finishManagedUploadFinalize('finalizing-upload', 60)
    await expect(repository.finishManagedUploadFinalize('finalizing-upload', 60)).resolves.toBeUndefined()
    expect(await repository.managedStorageRemaining(100)).toBe(40)
  })

  it('reconciliation clears interrupted asset writes but preserves durable upload finalization', async () => {
    await repository.claimManagedStorage('owner', 3)
    await repository.createUploadSession('finalizing-upload', 'owner', Date.now() + 60_000, 1)
    await repository.reserveUpload('finalizing-upload', 'owner', 40, Date.now() + 60_000, {
      count: 1,
      bytes: 100,
      managedBytes: 100,
    })
    await repository.beginManagedUploadFinalize('finalizing-upload')
    await repository.reconcileManagedStorageUsage(0)
    expect(await repository.reserveManagedAssetBytes(60, 100)).toBe(true)
    await repository.reconcileManagedStorageUsage(0)
    expect(await repository.managedStorageRemaining(100)).toBe(60)
  })

  it('returns the finalize reservation when an upload operation is abandoned', async () => {
    await repository.claimManagedStorage('owner', 3)
    await repository.createUploadSession('abandoned-upload', 'owner', Date.now() + 60_000, 3)
    await repository.reserveUpload('abandoned-upload', 'owner', 60, Date.now() + 60_000, {
      count: 3,
      bytes: 100,
      managedBytes: 100,
    })
    const operationId = crypto.randomUUID()
    await repository.beginOperation(operationId, {
      kind: 'upload',
      uploadId: 'abandoned-upload',
      ownerId: 'owner',
      requestId: crypto.randomUUID(),
      partPath: 'uploads/abandoned-upload.part',
      destinationPath: 'todo/model.stl',
      request: { name: 'Model', fileName: 'model.stl', quantity: 1, ownerUserId: 'owner' },
    })
    await repository.beginManagedUploadFinalize('abandoned-upload')

    await repository.abandonOperation(operationId)

    expect(await repository.managedStorageRemaining(100)).toBe(100)
    expect(await repository.expireUploads(Date.now() + 120_000)).toContain('abandoned-upload')
  })

  it('allows three managed workspaces to share one owner entitlement', async () => {
    await repository.claimManagedStorage('owner', 3)
    const second = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second workspace')).id)
    const third = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Third workspace')).id)
    const fourth = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Fourth workspace')).id)

    await expect(Promise.all([second.claimManagedStorage('owner', 3), third.claimManagedStorage('owner', 3)])).resolves.toEqual([
      true,
      true,
    ])
    await expect(second.claimManagedStorage('owner', 3)).resolves.toBe(false)
    await expect(fourth.claimManagedStorage('owner', 3)).rejects.toMatchObject({ status: 409 })
    await second.releaseManagedStorage()
    await expect(fourth.claimManagedStorage('owner', 3)).resolves.toBe(true)
  })

  it("carries a surviving workspace's managed storage usage over to the owner taking its entitlement", async () => {
    await insertUser(repository, { id: 'co-owner', name: 'Co-owner', email: 'co-owner@example.com', workspaceRole: 'owner' })
    await repository.claimManagedStorage('owner', 3)
    await repository.reconcileManagedStorageUsage(40)

    await repository.handOverManagedStorage('owner', [], 3)

    expect(await repository.managedStorageRemaining(100, 'co-owner')).toBe(60)
  })

  // A claim locks its account before counting; the handover has to do the same before choosing a successor.
  it.skipIf(backend === 'sqlite')(
    'keeps the successor within the workspace limit when it claims included storage during a handover',
    async () => {
      await insertUser(repository, { id: 'co-owner', name: 'Co-owner', email: 'co-owner@example.com', workspaceRole: 'owner' })
      await repository.claimManagedStorage('owner', 3)
      for (const name of ['First', 'Second'])
        await (await repository.scoped((await repository.createWorkspace({ id: 'co-owner' }, name)).id)).claimManagedStorage('co-owner', 3)
      const third = await repository.createWorkspace({ id: 'co-owner' }, 'Third')
      let handover: Promise<unknown> | undefined

      await repository.database.transaction(async (tx) => {
        await tx.run(drizzleSql`UPDATE managed_storage_accounts SET persisted_bytes = persisted_bytes WHERE owner_id = 'co-owner'`)
        await tx.run(drizzleSql`INSERT INTO managed_storage_entitlements (workspace_id, owner_id) VALUES (${third.id}, 'co-owner')`)
        handover = repository.handOverManagedStorage('owner', [], 3).catch(() => undefined)
        await vi.waitFor(async () =>
          expect(
            (
              await repository.database.get<{ waiting: number }>(
                drizzleSql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock'`,
              )
            )?.waiting,
          ).toBe(1),
        )
      })
      await handover

      expect(await repository.managedStorageEntitlementCount('co-owner')).toBe(3)
    },
  )

  async function waitForLockWaiters(expected: number, settled: () => boolean = () => false) {
    await vi.waitFor(async () => {
      const waiting = (
        await repository.database.get<{ waiting: number }>(
          drizzleSql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock'`,
        )
      )?.waiting
      expect(settled() || waiting === expected).toBe(true)
    })
  }

  async function managedStorageRemainders() {
    return {
      successor: await repository.managedStorageRemaining(100, 'co-owner'),
      previous: await repository.managedStorageRemaining(100, 'owner'),
    }
  }

  async function reserveUploadBytes(bytes: number) {
    await repository.createUploadSession('moving-upload', 'owner', Date.now() + 60_000, 1)
    await repository.reserveUpload('moving-upload', 'owner', bytes, Date.now() + 60_000, { count: 1, bytes: 100, managedBytes: 100 })
  }

  // The handover is held after locking both accounts, so each operation reads the old holder and then waits for its lock.
  it.skipIf(backend === 'sqlite').each([
    { operation: 'an asset removal', setup: async () => {}, run: () => repository.finishManagedAssetReservation(0, -40), successor: 100 },
    { operation: 'an asset reservation', setup: async () => {}, run: () => repository.reserveManagedAssetBytes(10, 100), successor: 50 },
    { operation: 'a usage reconciliation', setup: async () => {}, run: () => repository.reconcileManagedStorageUsage(25), successor: 75 },
    {
      operation: 'an upload finalization start',
      setup: () => reserveUploadBytes(30),
      run: () => repository.beginManagedUploadFinalize('moving-upload'),
      successor: 30,
    },
    {
      operation: 'an upload finalization finish',
      setup: async () => {
        await reserveUploadBytes(30)
        await repository.beginManagedUploadFinalize('moving-upload')
      },
      run: () => repository.finishManagedUploadFinalize('moving-upload', 30),
      successor: 30,
    },
  ])('settles $operation against the account that takes the entitlement mid-flight', async ({ setup, run, successor }) => {
    await insertUser(repository, { id: 'co-owner', name: 'Co-owner', email: 'co-owner@example.com', workspaceRole: 'owner' })
    await repository.claimManagedStorage('owner', 3)
    await repository.reconcileManagedStorageUsage(40)
    await setup()
    let handover: Promise<unknown> | undefined
    let operation: Promise<unknown> | undefined

    await repository.database.transaction(async (tx) => {
      await tx.run(drizzleSql`SELECT owner_id FROM managed_storage_entitlements WHERE workspace_id = 'test-workspace' FOR UPDATE`)
      handover = repository.handOverManagedStorage('owner', [], 3)
      await waitForLockWaiters(1)
      operation = run()
      await waitForLockWaiters(2)
    })
    await Promise.all([handover, operation])

    expect(await managedStorageRemainders()).toEqual({ successor, previous: 100 })
  })

  // The old holder's account is held, so the operation reads it as holder and then waits while the entitlement is released and
  // reclaimed. The release needs that lock too, so either the operation settles first or it finds no entitlement and is refused.
  it.skipIf(backend === 'sqlite')('keeps account usage exact when an operation overlaps a release and reclaim', async () => {
    await insertUser(repository, { id: 'co-owner', name: 'Co-owner', email: 'co-owner@example.com', workspaceRole: 'owner' })
    await repository.claimManagedStorage('owner', 3)
    await repository.reconcileManagedStorageUsage(40)
    let operation: Promise<unknown> | undefined
    let moved: Promise<unknown> | undefined
    let movedSettled = false

    await repository.database.transaction(async (tx) => {
      await tx.run(drizzleSql`UPDATE managed_storage_accounts SET persisted_bytes = persisted_bytes WHERE owner_id = 'owner'`)
      operation = repository.finishManagedAssetReservation(0, 10).catch((error: Error) => {
        if (error.message !== 'managed storage entitlement is missing') throw error
      })
      await waitForLockWaiters(1)
      moved = repository
        .releaseManagedStorage()
        .then(() => repository.claimManagedStorage('co-owner', 3))
        .finally(() => (movedSettled = true))
      await waitForLockWaiters(2, () => movedSettled)
    })
    await Promise.all([operation, moved])
    const [{ usedBytes }] = await repository.managedStorageWorkspaceUsage('co-owner')

    expect(await managedStorageRemainders()).toEqual({ successor: 100 - usedBytes, previous: 100 })
  })

  it("carries a workspace's managed storage usage across a release and reclaim", async () => {
    await insertUser(repository, { id: 'co-owner', name: 'Co-owner', email: 'co-owner@example.com', workspaceRole: 'owner' })
    await repository.claimManagedStorage('owner', 3)
    await repository.reconcileManagedStorageUsage(40)

    await repository.releaseManagedStorage()
    await repository.claimManagedStorage('co-owner', 3)

    expect(await managedStorageRemainders()).toEqual({ successor: 60, previous: 100 })
  })

  it('leaves the entitlement of a workspace deleted with the account out of the handover', async () => {
    await repository.claimManagedStorage('owner', 3)

    expect(await repository.managedStorageHandoverBlockers('owner', ['test-workspace'], 3)).toEqual([])
  })

  it('reports a surviving workspace with no other owner to take its entitlement', async () => {
    await repository.claimManagedStorage('owner', 3)

    expect(await repository.managedStorageHandoverBlockers('owner', [], 3)).toEqual(['Test workspace'])
  })

  it('atomically reserves a request against overlapping durable operations', async () => {
    const id = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    await repository.beginOperation(crypto.randomUUID(), {
      kind: 'move',
      requestId: id,
      fromStatus: 'todo',
      toStatus: 'done',
      count: 1,
      sourcePath: 'todo/gear.stl',
      destinationPath: 'done/gear.stl',
    })
    await expect(repository.beginOperation(crypto.randomUUID(), { kind: 'delete', requestId: id, assets: [] })).rejects.toThrow(
      expect.objectContaining({ status: 409 }),
    )
    await expect(repository.updateRequest(id, { quantity: 2 })).rejects.toThrow(expect.objectContaining({ status: 409 }))
    expect(await repository.getRequest(id)).toMatchObject({ quantity: 1, filePath: 'todo/gear.stl' })
  })

  it('rejects move completion arguments that differ from the stored operation payload', async () => {
    const requestId = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const otherRequestId = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const operationId = crypto.randomUUID()
    await repository.beginOperation(operationId, {
      kind: 'move',
      requestId,
      fromStatus: 'todo',
      toStatus: 'done',
      count: 1,
      sourcePath: 'todo/gear.stl',
      destinationPath: 'done/gear.stl',
    })
    await repository.markOperationAssetsMoved(operationId)

    await expect(
      repository.completeMoveOperation(operationId, {
        id: otherRequestId,
        from: 'todo',
        to: 'done',
        count: 1,
        filePath: 'done/bracket.stl',
      }),
    ).rejects.toThrow('operation payload mismatch')
    expect(await repository.getRequest(requestId)).toMatchObject({ counts: { todo: 1, done: 0 }, filePath: 'todo/gear.stl' })
    expect(await repository.getRequest(otherRequestId)).toMatchObject({ counts: { todo: 1, done: 0 }, filePath: 'todo/bracket.stl' })
    expect(await repository.listOperations()).toMatchObject([{ id: operationId, state: 'assets_moved' }])
  })

  it('rejects delete completion for a different request or operation kind', async () => {
    const requestId = await repository.createRequest({
      name: 'Gear',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const otherRequestId = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 1,
      ownerUserId: 'maker',
    })
    const deleteOperationId = crypto.randomUUID()
    await repository.beginOperation(deleteOperationId, { kind: 'delete', requestId, assets: [] })

    await expect(repository.completeDeleteOperation(deleteOperationId, otherRequestId)).rejects.toThrow('operation payload mismatch')
    expect(await repository.getRequest(requestId)).toBeDefined()
    expect(await repository.getRequest(otherRequestId)).toBeDefined()
    expect(await repository.listOperations()).toMatchObject([{ id: deleteOperationId, state: 'prepared' }])

    const moveOperationId = crypto.randomUUID()
    await repository.abandonOperation(deleteOperationId)
    await repository.beginOperation(moveOperationId, {
      kind: 'move',
      requestId,
      fromStatus: 'todo',
      toStatus: 'done',
      count: 1,
      sourcePath: 'todo/gear.stl',
      destinationPath: 'done/gear.stl',
    })
    await expect(repository.completeDeleteOperation(moveOperationId, requestId)).rejects.toThrow('operation kind mismatch')
    expect(await repository.getRequest(requestId)).toBeDefined()
  })

  it('starts one model revision for an upload however many completions of it run at once, and puts the model on once', async () => {
    const requestId = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const payload = {
      kind: 'attach' as const,
      uploadId: 'raced-upload',
      ownerId: 'owner',
      requestId,
      partPath: 'uploads/raced-upload.part',
      destinationPath: 'todo/bracket.stl',
      fileName: 'bracket.stl',
      replaced: [{ originalPath: 'todo/bracket.stl', trashPath: 'trash/raced/todo/bracket.stl' }],
    }
    await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
    await repository.beginUploadOperation('raced', payload)
    // Counts each statement that puts a model on the request, so a completion that repeats the first one's writes shows.
    if (backend === 'postgres') {
      await repository.database.run(drizzleSql.raw(`CREATE TABLE model_writes (request_id text NOT NULL)`))
      await repository.database.run(
        drizzleSql.raw(
          `CREATE FUNCTION count_model_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO model_writes VALUES (NEW.id); RETURN NEW; END; $$`,
        ),
      )
      await repository.database.run(
        drizzleSql.raw(
          `CREATE TRIGGER count_model_writes AFTER UPDATE OF file_name ON requests FOR EACH ROW EXECUTE FUNCTION count_model_writes()`,
        ),
      )
    }
    // On PostgreSQL another connection holds the request's row, so both completions are under way before either commits.
    const blocker = backend === 'postgres' ? postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined }) : undefined
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const holding = blocker?.begin(async (sql) => {
      await sql`SELECT id FROM requests WHERE id = ${requestId} FOR UPDATE`
      await held
    })
    // A live completion, and another instance's start-up replay of the same upload.
    const replay = await reopenRepository()
    try {
      const completions = Promise.all([
        repository.completeAttachOperation('raced', payload),
        replay.completeAttachOperation('raced', payload),
      ])
      if (blocker) {
        await waitForLockWaiters(2)
        release()
        await holding
      }
      expect((await completions).map((completion) => completion.requestId)).toEqual([requestId, requestId])
      if (backend === 'postgres') {
        // The second completion finds the upload complete rather than putting the model on again after the first.
        expect(await repository.database.all(drizzleSql.raw(`SELECT request_id FROM model_writes`))).toEqual([{ request_id: requestId }])
      }
    } finally {
      release()
      await blocker?.end()
      await replay.close()
      if (backend === 'postgres') {
        await repository.database.run(drizzleSql.raw(`DROP TRIGGER count_model_writes ON requests`))
        await repository.database.run(drizzleSql.raw(`DROP FUNCTION count_model_writes()`))
        await repository.database.run(drizzleSql.raw(`DROP TABLE model_writes`))
      }
    }

    expect(
      await repository.database.select({ modelRevision: requests.modelRevision }).from(requests).where(eq(requests.id, requestId)).get(),
    ).toEqual({ modelRevision: 1 })
  })

  it('starts one model revision when a release before this one completes the same upload beside it', async () => {
    const requestId = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const payload = {
      kind: 'attach' as const,
      uploadId: 'rolling-upload',
      ownerId: 'owner',
      requestId,
      partPath: 'uploads/rolling-upload.part',
      destinationPath: 'todo/bracket.stl',
      fileName: 'bracket.stl',
      replaced: [{ originalPath: 'todo/bracket.stl', trashPath: 'trash/rolling/todo/bracket.stl' }],
    }
    await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
    await repository.beginUploadOperation('rolling', payload)
    // As that release completes an attach: no workspace lock, and the revision raised by hand.
    const putOn = drizzleSql`
      UPDATE requests SET file_name = 'bracket.stl', file_path = 'todo/bracket.stl', model_revision = model_revision + 1, updated_at = 2
      WHERE id = ${requestId}
    `
    const revision = async () =>
      (await repository.database.select({ modelRevision: requests.modelRevision }).from(requests).where(eq(requests.id, requestId)).get())
        ?.modelRevision

    if (backend === 'postgres') {
      // It holds the request's row while this release's completion waits on it, then commits the upload complete.
      const older = postgres(process.env.POSTGRES_TEST_URL!, { max: 1, onnotice: () => undefined })
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      let wrote = () => {}
      const written = new Promise<void>((resolve) => (wrote = resolve))
      try {
        const completing = older.begin(async (sql) => {
          await sql`UPDATE requests SET file_name = 'bracket.stl', file_path = 'todo/bracket.stl', model_revision = model_revision + 1, updated_at = 2 WHERE id = ${requestId}`
          wrote()
          await held
          await sql`UPDATE upload_sessions SET completed_request_id = ${requestId}, bytes = 0 WHERE id = ${payload.uploadId}`
          await sql`UPDATE operations SET state = 'committed' WHERE id = 'rolling'`
        })
        await written
        const current = repository.completeAttachOperation('rolling', payload)
        await waitForLockWaiters(1)
        release()
        await completing
        expect((await current).requestId).toBe(requestId)
      } finally {
        release()
        await older.end()
      }
    } else {
      // SQLite runs one writer at a time, so this release completes first and the older one writes after it commits.
      await repository.completeAttachOperation('rolling', payload)
    }
    // The older release's completion that read the upload unfinished before the other committed.
    await repository.database.run(putOn)

    expect(await revision()).toBe(1)
  })

  it('starts a model revision when a model is copied onto a request that had only a link, and none when it had a model', async () => {
    const source = await repository.createRequest({
      name: 'Source',
      fileName: 'gear.stl',
      filePath: 'todo/gear.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const linked = await repository.createRequest({
      name: 'Linked',
      sourceUrl: 'https://example.com/gear',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const copy = (id: string, requestId: string) => ({
      id,
      payload: {
        kind: 'copyModel' as const,
        requestId,
        sourceRequestId: source,
        sourcePath: 'todo/gear.stl',
        destinationPath: `todo/${id}.stl`,
        fileName: 'gear.stl',
      },
    })
    const revisions = async () =>
      (await repository.database.select({ modelRevision: requests.modelRevision }).from(requests).where(eq(requests.id, linked)).get())
        ?.modelRevision
    const first = copy('copy-1', linked)
    await repository.beginOperation(first.id, first.payload)

    const copied = await repository.completeCopyModelOperation(first.id, first.payload)
    const afterCopy = await revisions()
    await repository.finishOperation(first.id)
    const again = copy('copy-2', linked)
    await repository.beginOperation(again.id, again.payload)

    expect({
      copied,
      afterCopy,
      kept: await repository.completeCopyModelOperation(again.id, again.payload),
      final: await revisions(),
    }).toEqual({
      copied: true,
      afterCopy: 1,
      kept: false,
      final: 1,
    })
  })

  it('hands back the files it takes off the request that the upload never named, except those the new model’s pass writes', async () => {
    const requestId = await repository.createRequest({
      name: 'Bracket',
      fileName: 'old.stl',
      filePath: 'todo/old.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const payload = {
      kind: 'attach' as const,
      uploadId: 'late-upload',
      ownerId: 'owner',
      requestId,
      partPath: 'uploads/late-upload.part',
      destinationPath: 'todo/new.stl',
      fileName: 'new.stl',
      // The upload read the request while it held only its model.
      replaced: [{ originalPath: 'todo/old.stl', trashPath: 'trash/late/old.stl' }],
    }
    await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
    await repository.beginUploadOperation('late', payload)
    // A pass recorded these after the upload read the request; the preview shares the new model's key.
    await repository.database
      .update(requests)
      .set({ thumbnailPath: 'thumbnails/old.png', meshPath: 'meshes/old.stl', previewPath: 'previews/new.phm' })
      .where(eq(requests.id, requestId))
      .run()

    expect({
      completed: await repository.completeAttachOperation('late', payload),
      replayed: await repository.completeAttachOperation('late', payload),
    }).toEqual({
      completed: { requestId, unreplaced: ['meshes/old.stl', 'thumbnails/old.png'] },
      replayed: { requestId, unreplaced: [] },
    })
  })

  it('slices no mesh of the first model once a second upload that raced it is put on, and slices the new one once it is ready', async () => {
    const profiles = { machine: '{}', process: '{}', filament: '{}' }
    await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'PLA', engine: 'orcaslicer', profiles, digest: 'd' }])
    const requestId = await repository.createRequest({
      name: 'Linked',
      sourceUrl: 'https://example.com/bracket',
      quantity: 1,
      ownerUserId: 'owner',
    })
    // Both uploads read the request while it had only a link, so neither names a model it replaces.
    const attach = async (name: string) => {
      const payload = {
        kind: 'attach' as const,
        uploadId: `${name}-upload`,
        ownerId: 'owner',
        requestId,
        partPath: `uploads/${name}-upload.part`,
        destinationPath: `todo/${name}.step`,
        fileName: `${name}.step`,
      }
      await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
      await repository.beginUploadOperation(name, payload)
      await repository.completeAttachOperation(name, payload)
    }
    const setMesh = async (meshPath: string) =>
      await repository.database.update(requests).set({ meshPath }).where(eq(requests.id, requestId)).run()
    const now = Date.now()
    const choose: Parameters<DrizzleRepository['claimEstimateJob']>[0] = (candidates, presets, printers) =>
      nextEstimateClaim(candidates, presets, new Map(printers.map((printer) => [printer.id, printer.printType])), now)
    const lease = { claimedAt: now, leaseExpiresAt: now + 60_000 }

    await attach('first')
    // The asset worker tessellates the first model.
    await setMesh('meshes/first.stl')
    await attach('second')
    const replaced = await repository.database
      .select({ meshPath: requests.meshPath, modelRevision: requests.modelRevision })
      .from(requests)
      .where(eq(requests.id, requestId))
      .get()
    // Were the first model's mesh still on the request, it would not be the second model's.
    await setMesh('meshes/first.stl')
    const beforeMesh = await repository.claimEstimateJob(choose, { id: 'stale-mesh', ...lease })
    await setMesh('meshes/second.stl')
    const claimed = await repository.claimEstimateJob(choose, { id: 'own-mesh', ...lease })

    expect({
      replaced,
      beforeMesh,
      claimed: claimed.job && { modelPath: claimed.job.modelPath, modelRevision: claimed.job.modelRevision },
    }).toEqual({
      replaced: { meshPath: null, modelRevision: 2 },
      beforeMesh: { abandoned: 0 },
      claimed: { modelPath: 'meshes/second.stl', modelRevision: 2 },
    })
  })

  it('keeps the model revision when a write puts the file name back without a model', async () => {
    const requestId = await repository.createRequest({
      name: 'Bracket',
      fileName: 'bracket.stl',
      filePath: 'todo/bracket.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    // A replacement under way on another request starts no revision on this one.
    const otherId = await repository.createRequest({
      name: 'Hinge',
      fileName: 'hinge.stl',
      filePath: 'todo/hinge.stl',
      quantity: 1,
      ownerUserId: 'owner',
    })
    const other = {
      kind: 'attach' as const,
      uploadId: 'other-upload',
      ownerId: 'owner',
      requestId: otherId,
      partPath: 'uploads/other-upload.part',
      destinationPath: 'todo/hinge.stl',
      fileName: 'hinge.stl',
      replaced: [{ originalPath: 'todo/hinge.stl', trashPath: 'trash/other/todo/hinge.stl' }],
    }
    await repository.createUploadSession(other.uploadId, other.ownerId, Date.now() + 60_000, 3)
    await repository.beginUploadOperation('other', other)
    // A release before this one locks the row this way when it measures a model, and raises the revision by hand when it
    // puts one on; with no attach or copy under way, neither is another model.
    await repository.database.run(drizzleSql`UPDATE requests SET file_name = file_name WHERE id = ${requestId}`)
    await repository.database.run(
      drizzleSql`UPDATE requests SET file_name = 'bracket.stl', model_revision = model_revision + 1 WHERE id = ${requestId}`,
    )
    const unchanged = await repository.database
      .select({ modelRevision: requests.modelRevision })
      .from(requests)
      .where(eq(requests.id, requestId))
      .get()
    // This release's measurement pass of the model it has, while a replacement is under way, is not the replacement.
    const payload = {
      kind: 'attach' as const,
      uploadId: 'measured-upload',
      ownerId: 'owner',
      requestId,
      partPath: 'uploads/measured-upload.part',
      destinationPath: 'todo/bracket.stl',
      fileName: 'bracket.stl',
      replaced: [{ originalPath: 'todo/bracket.stl', trashPath: 'trash/measured/todo/bracket.stl' }],
    }
    await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
    await repository.beginUploadOperation('measured', payload)
    await repository.setModelDimensions(requestId, { widthMm: 40, depthMm: 40, heightMm: 12 }, 9000, 4200, ['geometry'])

    expect({
      unchanged,
      measured: await repository.database
        .select({ modelRevision: requests.modelRevision })
        .from(requests)
        .where(eq(requests.id, requestId))
        .get(),
    }).toEqual({ unchanged: { modelRevision: 0 }, measured: { modelRevision: 0 } })
  })

  it('has the trigger that raises model revisions once every migration has run', async () => {
    const triggers =
      backend === 'postgres'
        ? await repository.database.all<{ name: string }>(
            drizzleSql`SELECT tgname AS name FROM pg_trigger WHERE tgrelid = 'requests'::regclass AND NOT tgisinternal`,
          )
        : await repository.database.all<{ name: string }>(
            drizzleSql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'requests'`,
          )

    expect(triggers).toEqual([{ name: 'requests_model_revision' }])
  })

  it('rejects upload completion data that differs from the stored operation payload', async () => {
    const operationId = crypto.randomUUID()
    const payload = {
      kind: 'upload' as const,
      uploadId: 'journaled-upload',
      ownerId: 'owner',
      requestId: crypto.randomUUID(),
      partPath: 'uploads/journaled-upload.part',
      destinationPath: 'todo/model.stl',
      request: {
        name: 'Model',
        fileName: 'model.stl',
        quantity: 1,
        ownerUserId: 'owner',
      },
    }
    await repository.createUploadSession(payload.uploadId, payload.ownerId, Date.now() + 60_000, 3)
    await repository.beginUploadOperation(operationId, payload)

    await expect(repository.completeUploadOperation(operationId, { ...payload, requestId: crypto.randomUUID() })).rejects.toThrow(
      'operation payload mismatch',
    )
    expect(await repository.getRequest(payload.requestId)).toBeUndefined()
    expect(await repository.getCompletedUpload(payload.uploadId, payload.ownerId)).toBeUndefined()
    expect(await repository.listOperations()).toMatchObject([{ id: operationId, state: 'prepared', payload }])
  })

  it('does not persist a newly rejected upload session', async () => {
    const expires = Date.now() + 60_000
    for (const id of ['quota-upload-one', 'quota-upload-two', 'quota-upload-three']) {
      expect(await repository.createUploadSession(id, 'owner', expires, 3)).toEqual({ fresh: true })
      expect(await repository.reserveUpload(id, 'owner', 1, expires, { count: 3, bytes: 100 })).toBe(true)
    }
    await expect(repository.createUploadSession('quota-upload-four', 'owner', expires, 3)).rejects.toThrow(
      expect.objectContaining({ status: 429 }),
    )
    expect(
      (await repository.database.select({ count: count() }).from(uploadSessions).where(eq(uploadSessions.ownerId, 'owner')).get())?.count,
    ).toBe(3)
    await repository.expireUploads(expires + 1)
    expect(await repository.createUploadSession('quota-upload-four', 'owner', expires + 60_000, 3)).toEqual({ fresh: true })
  })

  it('explains why a new upload session was rejected', async () => {
    const expires = Date.now() + 60_000
    await repository.createUploadSession('only-upload', 'owner', expires, 1)
    await repository.reserveUpload('only-upload', 'owner', 1, expires, { count: 1, bytes: 100 })
    await expect(repository.createUploadSession('rejected-upload', 'owner', expires, 1)).rejects.toThrow(
      expect.objectContaining({ statusText: 'too many incomplete uploads' }),
    )
  })

  it('releases the oldest idle upload when the limit is reached', async () => {
    const idleBefore = Date.now() + 60_000
    for (const [id, offset] of [
      ['idle-upload-old', -2],
      ['idle-upload-newer', -1],
      ['active-upload', 1],
    ] as const) {
      await repository.createUploadSession(id, 'owner', idleBefore + offset, 3)
      await repository.reserveUpload(id, 'owner', 1, idleBefore + offset, { count: 3, bytes: 100 })
    }
    expect(await repository.createUploadSession('next-upload', 'owner', idleBefore + 60_000, 3, idleBefore)).toEqual({ fresh: true })
    expect(
      (await repository.database.select({ id: uploadSessions.id }).from(uploadSessions).where(eq(uploadSessions.ownerId, 'owner')).all())
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['active-upload', 'idle-upload-newer', 'idle-upload-old', 'next-upload'])
    expect(await repository.refreshUploadSession('idle-upload-old', 'owner', idleBefore, 1)).toBe(false)
    expect(await repository.expireUploads(Date.now())).toEqual(['idle-upload-old'])
  })

  it('keeps rejecting new uploads while every unfinished upload is active', async () => {
    const idleBefore = Date.now() + 60_000
    for (const id of ['active-upload-one', 'active-upload-two', 'active-upload-three']) {
      await repository.createUploadSession(id, 'owner', idleBefore, 3)
      await repository.reserveUpload(id, 'owner', 1, idleBefore, { count: 3, bytes: 100 })
    }
    await expect(repository.createUploadSession('next-upload', 'owner', idleBefore + 60_000, 3, idleBefore)).rejects.toThrow(
      expect.objectContaining({ status: 429 }),
    )
  })

  it('releases a cancelled upload session', async () => {
    const expires = Date.now() + 60_000
    await repository.createUploadSession('cancelled-upload', 'owner', expires, 1)
    await repository.reserveUpload('cancelled-upload', 'owner', 1, expires, { count: 1, bytes: 100 })
    expect(await repository.refreshUploadSession('cancelled-upload', 'owner', expires, 2)).toBe(false)
    expect(await repository.canCancelUpload('cancelled-upload', 'other')).toBe(false)
    await repository.releaseUploadSession('cancelled-upload', 'owner')
    expect(await repository.createUploadSession('next-upload', 'owner', expires, 1)).toEqual({ fresh: true })
  })

  it('does not let rejected upload creations consume future quota', async () => {
    const expires = Date.now() + 60_000
    for (const id of ['rejected-upload-one', 'rejected-upload-two', 'rejected-upload-three']) {
      await repository.createUploadSession(id, 'owner', expires, 3)
      expect(await repository.reserveUpload(id, 'owner', 101, expires, { count: 3, bytes: 100 })).toBe(false)
    }
    expect(await repository.createUploadSession('accepted-upload', 'owner', expires, 3)).toEqual({ fresh: true })
    expect(await repository.reserveUpload('accepted-upload', 'owner', 100, expires, { count: 3, bytes: 100 })).toBe(true)
    expect(await repository.incompleteUploadStats(Date.now())).toEqual({ count: 1, bytes: 100 })
  })

  it.skipIf(backend === 'postgres')('enforces incomplete-upload quotas after reopening the database', async () => {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-sqlite-'))
    const file = path.join(directory, 'test.sqlite')
    const expires = Date.now() + 60_000
    const first = await DrizzleRepository.open(file)
    await insertUser(first, { id: 'owner', name: 'Owner', email: 'push-owner@example.com' })
    await first.createUploadSession('restart-upload-one', 'owner', expires, 3)
    expect(await first.reserveUpload('restart-upload-one', 'owner', 70, expires, { count: 2, bytes: 100 })).toBe(true)
    await first.createUploadSession('restart-upload-two', 'owner', expires, 2)
    expect(await first.reserveUpload('restart-upload-two', 'owner', 30, expires, { count: 2, bytes: 100 })).toBe(true)
    await expect(first.createUploadSession('restart-upload-rejected', 'owner', expires, 2)).rejects.toThrow(
      expect.objectContaining({ status: 429 }),
    )
    await first.close()
    const reopened = await DrizzleRepository.open(file)
    expect(await reopened.reserveUpload('restart-upload-two', 'owner', 31, expires, { count: 2, bytes: 100 })).toBe(false)
    expect(await reopened.createUploadSession('restart-upload-one', 'owner', expires, 2)).toEqual({ fresh: false })
    await expect(reopened.createUploadSession('restart-upload-rejected', 'owner', expires, 2)).rejects.toThrow(
      expect.objectContaining({ status: 429 }),
    )
    await reopened.close()
    await fs.promises.rm(directory, { recursive: true, force: true })
  })
})

async function truncatePostgreSQL(url: string) {
  const client = postgres(url, { max: 1, onnotice: () => undefined })
  try {
    await client.unsafe(
      `DO $$ DECLARE table_name text; BEGIN FOR table_name IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP EXECUTE 'TRUNCATE TABLE public.' || quote_ident(table_name) || ' CASCADE'; END LOOP; END $$`,
    )
  } finally {
    await client.end()
  }
}

async function resetPostgreSQL(url: string) {
  const client = postgres(url, { max: 1, onnotice: () => undefined })
  try {
    await client`DROP SCHEMA public CASCADE`
    await client`DROP SCHEMA IF EXISTS drizzle CASCADE`
    await client`CREATE SCHEMA public`
  } finally {
    await client.end()
  }
}

describe('databasePath', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('uses the STL Quest database name for new data directories', async () => {
    const temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-database-'))
    vi.stubEnv('DATA_DIR', temporary)

    expect(databasePath()).toBe(path.join(temporary, 'stlquest.sqlite'))
  })
})
