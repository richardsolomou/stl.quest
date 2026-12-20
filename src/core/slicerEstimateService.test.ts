import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { and, eq } from 'drizzle-orm'
import { DrizzleRepository } from '../db/repository'
import { estimateJob } from '../db/repository/estimates'
import { estimateJobs, user } from '../db/schema'
import type { QuotingPreset } from './quotingPresets'
import { ESTIMATE_CANDIDATE_LIMIT, ESTIMATE_LEASE_MS, MAX_ESTIMATE_ATTEMPTS } from './slicerEstimates'
import { STLQuestService } from './services'
import type { Identity } from './types'

const admin: Identity = { id: 'admin', email: 'admin@example.com', name: 'Ada Admin', role: 'admin' }
const profiles = { machine: '{"printer_model":"MK4"}', process: '{"layer_height":"0.2"}', filament: '{"filament_type":["PLA"]}' }
const preset = (extra: Partial<QuotingPreset> = {}): QuotingPreset => ({
  id: 'pla',
  name: 'MK4 PLA',
  engine: 'orcaslicer',
  profiles,
  digest: '',
  ...extra,
})
const result = (presetDigest: string) => ({ seconds: 2430, grams: 24.9, engineVersion: '2.5.4', presetDigest })

describe('slicer estimates', () => {
  let root: string
  let database: DrizzleRepository
  let repository: DrizzleRepository
  let workspaceId: string
  let service: STLQuestService
  const capture = vi.fn()
  const publish = vi.fn()

  const serviceFor = (scoped: DrizzleRepository) =>
    new STLQuestService(
      scoped,
      new LocalAssetStore(path.join(root, 'assets')),
      new UploadStaging(path.join(root, 'staging')),
      { publish },
      { capture, exception: async () => undefined },
      { remove: async () => undefined },
    )
  const request = async (filePath: string, extra: { printerId?: string; requestedPrintType?: 'resin' | 'filament' } = {}) =>
    await repository.createRequest({
      name: filePath,
      fileName: path.basename(filePath),
      filePath,
      quantity: 1,
      ownerUserId: admin.id,
      ...extra,
    })
  const status = async (requestId: string) => {
    const row = await database.database
      .select()
      .from(estimateJobs)
      .where(and(eq(estimateJobs.workspaceId, workspaceId), eq(estimateJobs.requestId, requestId)))
      .get()
    return row && estimateJob(row)
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-estimates-'))
    database = await DrizzleRepository.create(createDatabase(':memory:'))
    const now = new Date()
    await database.database
      .insert(user)
      .values({ ...admin, emailVerified: true, createdAt: now, updatedAt: now, role: 'requester' })
      .run()
    const workspace = await database.createWorkspace({ id: admin.id }, 'Home')
    workspaceId = workspace.id
    repository = await database.scoped(workspace.id)
    await repository.changeInventory('printers', () => [
      { id: 'mk4', name: 'MK4', printType: 'filament' },
      { id: 'sla', name: 'Form', printType: 'resin' },
    ])
    capture.mockClear()
    publish.mockClear()
    service = serviceFor(repository)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await database.close()
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  it('stores a preset with the server’s digest of its profiles, never the caller’s', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset({ digest: 'forged' }), admin)

    expect(stored.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(capture).toHaveBeenCalledWith(admin.id, 'quoting_presets_saved', { preset_count: 1, with_printer_count: 0 })
    const [updated] = await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, process: '{}' } }, admin)
    expect(updated.digest).not.toBe(stored.digest)
  })

  it('refuses a preset bound to a resin printer or to one that does not exist', async () => {
    const refused = async (printerId: string) =>
      await service.createInventoryItem('quotingPresets', preset({ printerId }), admin).catch((error: Response) => error.status)

    expect([await refused('sla'), await refused('gone')]).toEqual([409, 409])
  })

  it('claims a request, takes its estimate, and has nothing more to claim', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')

    const claimed = await service.claimEstimate(admin)
    expect(claimed).toMatchObject({
      job: { requestId, presetId: 'pla', presetDigest: stored.digest, modelPath: 'models/a.stl', status: 'claimed', attempts: 1 },
      preset: { id: 'pla', profiles },
    })
    expect(claimed?.job.leaseExpiresAt).toBe(Date.now() + ESTIMATE_LEASE_MS)
    expect(await service.claimEstimate(admin)).toBeUndefined()

    publish.mockClear()
    await service.completeEstimate(claimed!.job.id, result(stored.digest), admin)

    expect(await status(requestId)).toMatchObject({ status: 'done', seconds: 2430, grams: 24.9, engineVersion: '2.5.4' })
    expect(publish).toHaveBeenCalledWith('estimate.changed')
    expect(capture).toHaveBeenCalledWith(admin.id, 'slicer_estimate_completed', { engine: 'orcaslicer', attempt_count: 1 })
    expect(await service.claimEstimate(admin)).toBeUndefined()
  })

  it('claims only filament requests with an STL, an OBJ, or a tessellated CAD model, newest first', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const obj = await request('models/b.obj')
    await request('models/c.3mf')
    await request('models/d.step')
    await request('models/e.stl', { printerId: 'sla' })
    await request('models/f.stl', { requestedPrintType: 'resin' })

    expect((await service.claimEstimate(admin))?.job.requestId).toBe(obj)
    expect(await service.claimEstimate(admin)).toBeUndefined()
  })

  it('estimates nothing without an active preset', async () => {
    await request('models/a.stl')
    expect(await service.claimEstimate(admin)).toBeUndefined()

    await service.createInventoryItem('quotingPresets', preset(), admin)
    await service.setInventoryItemArchived('quotingPresets', 'pla', true, admin)
    expect(await service.claimEstimate(admin)).toBeUndefined()
  })

  it('refuses a result sliced with other profiles than the claim’s, and keeps the claim', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)

    const refused = await service.completeEstimate(claimed!.job.id, result('other'), admin).catch((error: Response) => error.status)

    expect(refused).toBe(409)
    expect((await status(requestId))?.status).toBe('claimed')
  })

  it('refuses a result once the preset changed since the claim, and claims the request again', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)
    const [changed] = await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, process: '{}' } }, admin)

    const refused = await service.completeEstimate(claimed!.job.id, result(stored.digest), admin).catch((error: Response) => error.status)

    expect(refused).toBe(409)
    expect((await service.claimEstimate(admin))?.job).toMatchObject({ requestId, presetDigest: changed.digest, attempts: 1 })
  })

  it('refuses a result for a request archived since the claim', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)
    await repository.setRequestsArchived([requestId], Date.now())

    const refused = await service.completeEstimate(claimed!.job.id, result(stored.digest), admin).catch((error: Response) => error.status)

    expect(refused).toBe(409)
    expect(await service.claimEstimate(admin)).toBeUndefined()
  })

  it('refuses a result for a claim a newer one replaced after its lease ran out', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const first = await service.claimEstimate(admin)
    vi.setSystemTime(Date.now() + ESTIMATE_LEASE_MS)
    const second = await service.claimEstimate(admin)

    const refused = await service.completeEstimate(first!.job.id, result(stored.digest), admin).catch((error: Response) => error.status)
    const model = await service.estimateModel(first!.job.id, admin).catch((error: Response) => error.status)

    expect([refused, model, second?.job.attempts]).toEqual([404, 404, 2])
    expect((await status(requestId))?.id).toBe(second?.job.id)
  })

  it('serves no model for a claim already finished', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)
    await service.completeEstimate(claimed!.job.id, result(stored.digest), admin)

    expect(await service.estimateModel(claimed!.job.id, admin).catch((error: Response) => error.status)).toBe(409)
  })

  it('reaches an older request past a full page of newer ones with nothing to estimate', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const oldest = await request('models/old.stl')
    for (let index = 0; index < ESTIMATE_CANDIDATE_LIMIT; index++) {
      vi.setSystemTime(Date.now() + 1000)
      await request(`models/new-${index}.3mf`)
    }

    expect((await service.claimEstimate(admin))?.job.requestId).toBe(oldest)
  })

  it('serves a claim’s model only while its lease holds', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)

    expect(await service.estimateModel(claimed!.job.id, admin)).toBe('models/a.stl')
    vi.setSystemTime(claimed!.job.leaseExpiresAt)
    expect(await service.estimateModel(claimed!.job.id, admin).catch((error: Response) => error.status)).toBe(409)
  })

  it('keeps a failure final until the model or preset changes', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)

    await service.failEstimate(claimed!.job.id, { code: 'timeout', detail: 'slicing took over 120 s' }, admin)

    expect(await status(requestId)).toMatchObject({ status: 'failed', failureCode: 'timeout', failureDetail: 'slicing took over 120 s' })
    expect(await service.claimEstimate(admin)).toBeUndefined()
    const again = await service.failEstimate(claimed!.job.id, { code: 'engine_error' }, admin).catch((error: Response) => error.status)
    expect(again).toBe(409)
    await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, filament: '{}' } }, admin)
    expect((await service.claimEstimate(admin))?.job.requestId).toBe(requestId)
  })

  it('gives a request up as abandoned once its claims run out too often', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    for (let attempt = 1; attempt <= MAX_ESTIMATE_ATTEMPTS; attempt++) {
      expect((await service.claimEstimate(admin))?.job.attempts).toBe(attempt)
      vi.setSystemTime(Date.now() + ESTIMATE_LEASE_MS)
    }
    publish.mockClear()

    expect(await service.claimEstimate(admin)).toBeUndefined()
    expect(await status(requestId)).toMatchObject({ status: 'failed', failureCode: 'abandoned' })
    expect(publish).toHaveBeenCalledWith('estimate.changed')
  })

  it('deletes a request’s estimate with the request', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    await service.claimEstimate(admin)

    await repository.deleteRequest(requestId)

    expect(await status(requestId)).toBeUndefined()
  })

  it('deletes a preset’s estimates with the preset, counting them first', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    await service.claimEstimate(admin)
    await service.setInventoryItemArchived('quotingPresets', 'pla', true, admin)

    expect((await service.inventoryReferences('quotingPresets', 'pla', admin)).estimates).toBe(1)
    await service.deleteInventoryItem('quotingPresets', 'pla', admin)

    expect(await status(requestId)).toBeUndefined()
    expect(capture).toHaveBeenCalledWith(
      admin.id,
      'inventory_item_deleted',
      expect.objectContaining({ inventory_kind: 'quotingPresets', item_kind: 'quoting_preset', estimate_count: 1 }),
    )
  })

  it('archives and unbinds a deleted printer’s presets, so they never start estimating for every printer', async () => {
    await service.createInventoryItem('quotingPresets', preset({ printerId: 'mk4' }), admin)
    await service.setInventoryItemArchived('printers', 'mk4', true, admin)

    expect((await service.inventoryReferences('printers', 'mk4', admin)).quotingPresets).toBe(1)
    await service.deleteInventoryItem('printers', 'mk4', admin)

    expect(await repository.listInventory('quotingPresets')).toMatchObject([{ id: 'pla', archived: true }])
    expect((await repository.listInventory('quotingPresets'))[0].printerId).toBeUndefined()
  })

  it('keeps each workspace’s claims to itself', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl')
    const claimed = await service.claimEstimate(admin)
    const other = await database.createWorkspace({ id: admin.id }, 'Other')
    const otherService = serviceFor(await database.scoped(other.id))
    await otherService.createInventoryItem('quotingPresets', preset(), admin)

    expect(await otherService.claimEstimate(admin)).toBeUndefined()
    expect(await otherService.estimateModel(claimed!.job.id, admin).catch((error: Response) => error.status)).toBe(404)
    const refused = await otherService
      .completeEstimate(claimed!.job.id, result(claimed!.job.presetDigest), admin)
      .catch((error: Response) => error.status)
    expect(refused).toBe(404)
  })
})
