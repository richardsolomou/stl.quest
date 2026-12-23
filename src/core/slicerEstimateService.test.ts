import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { rawDatabase } from '../db/connection'
import { and, eq } from 'drizzle-orm'
import { DrizzleRepository } from '../db/repository'
import { estimateJob } from '../db/repository/estimates'
import { estimateJobs, user } from '../db/schema'
import type { QuotingPreset } from './quotingPresets'
import { ESTIMATE_CANDIDATE_LIMIT, ESTIMATE_LEASE_MS, MAX_ESTIMATE_ATTEMPTS } from './slicerEstimates'
import { STLQuestService } from './services'
import type { Identity } from './types'
import { USAGE_TRACKING_SETTING } from './usageTracking'

const admin: Identity = { id: 'admin', email: 'admin@example.com', name: 'Ada Admin', role: 'admin' }
/** The identity a slicer worker's token acts with, as `apiWorkspace` builds it for the admin who made the token. */
const worker: Identity = { ...admin, role: 'requester', estimateWorker: true }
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
  let staging: UploadStaging
  let uploads = 0
  const capture = vi.fn()
  const publish = vi.fn()

  const serviceFor = (scoped: DrizzleRepository) =>
    new STLQuestService(
      scoped,
      new LocalAssetStore(path.join(root, 'assets')),
      staging,
      { publish },
      { capture, exception: async () => undefined },
      { remove: async () => undefined },
    )
  const request = async (
    filePath: string,
    extra: { printerId?: string; requestedPrintType?: 'resin' | 'filament'; quantity?: number } = {},
  ) =>
    await repository.createRequest({
      name: filePath,
      fileName: path.basename(filePath),
      filePath,
      quantity: 1,
      ownerUserId: admin.id,
      ...extra,
    })
  /** Uploads `contents` as the request's model, as the request page does; a second upload under the same name replaces it. */
  const attach = async (requestId: string, fileName: string, contents: string) => {
    const uploadId = `estimate-upload-${(uploads += 1)}`
    const part = staging.uploadPart(uploadId)
    await fs.promises.writeFile(part, contents)
    await repository.createUploadSession(uploadId, admin.id, Date.now() + 60_000, contents.length)
    await service.attachModel(uploadId, part, requestId, fileName, admin)
  }
  const refusal = async (pending: Promise<unknown>) => await pending.then(() => 200).catch((error: Response) => error.status)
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
    staging = new UploadStaging(path.join(root, 'staging'))
    await staging.initialize()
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
      { id: 'x1', name: 'X1', printType: 'filament' },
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

  it('keeps the estimate methods to a slicer worker, and every other method from one', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)

    const refusals = await Promise.all([
      refusal(service.claimEstimate(admin)),
      refusal(service.estimateModel(claimed!.job.id, admin)),
      refusal(service.completeEstimate(claimed!.job.id, result(stored.digest), admin)),
      refusal(service.failEstimate(claimed!.job.id, { code: 'timeout' }, admin)),
      refusal(service.listRequests(worker)),
      refusal(service.createInventoryItem('quotingPresets', preset({ id: 'other' }), worker)),
    ])

    expect(refusals).toEqual([403, 403, 403, 403, 403, 403])
  })

  it('refuses a slicer worker at once from a method that answers without waiting', () => {
    let refused: unknown
    try {
      service.mcpToolCalled(worker, 'list_requests', { outcome: 'success', durationMs: 1 })
    } catch (error) {
      refused = error
    }

    expect({ status: (refused as Response | undefined)?.status, captured: capture.mock.calls }).toEqual({ status: 403, captured: [] })
  })

  it('claims a request, takes its estimate, and has nothing more to claim', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')

    const claimed = await service.claimEstimate(worker)
    expect(claimed).toMatchObject({
      job: { requestId, presetId: 'pla', presetDigest: stored.digest, modelPath: 'models/a.stl', status: 'claimed', attempts: 1 },
      preset: { id: 'pla', profiles },
    })
    expect(claimed?.job.leaseExpiresAt).toBe(Date.now() + ESTIMATE_LEASE_MS)
    expect(await service.claimEstimate(worker)).toBeUndefined()

    publish.mockClear()
    await service.completeEstimate(claimed!.job.id, result(stored.digest), worker)

    expect(await status(requestId)).toMatchObject({ status: 'done', seconds: 2430, grams: 24.9, engineVersion: '2.5.4' })
    expect(publish).toHaveBeenCalledWith('estimate.changed')
    expect(capture).toHaveBeenCalledWith(admin.id, 'slicer_estimate_completed', { engine: 'orcaslicer', attempt_count: 1 })
    expect(await service.claimEstimate(worker)).toBeUndefined()
  })

  it('claims only filament requests with an STL, an OBJ, or a tessellated CAD model, newest first', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const obj = await request('models/b.obj')
    await request('models/c.3mf')
    await request('models/d.step')
    await request('models/e.stl', { printerId: 'sla' })
    await request('models/f.stl', { requestedPrintType: 'resin' })

    expect((await service.claimEstimate(worker))?.job.requestId).toBe(obj)
    expect(await service.claimEstimate(worker)).toBeUndefined()
  })

  it('estimates nothing without an active preset', async () => {
    await request('models/a.stl')
    expect(await service.claimEstimate(worker)).toBeUndefined()

    await service.createInventoryItem('quotingPresets', preset(), admin)
    await service.setInventoryItemArchived('quotingPresets', 'pla', true, admin)
    expect(await service.claimEstimate(worker)).toBeUndefined()
  })

  it('refuses a result sliced with other profiles than the claim’s, and keeps the claim', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)

    const refused = await service.completeEstimate(claimed!.job.id, result('other'), worker).catch((error: Response) => error.status)

    expect(refused).toBe(409)
    expect((await status(requestId))?.status).toBe('claimed')
  })

  it('refuses a result once the preset changed since the claim, and claims the request again', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)
    const [changed] = await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, process: '{}' } }, admin)

    const refused = await service.completeEstimate(claimed!.job.id, result(stored.digest), worker).catch((error: Response) => error.status)

    expect(refused).toBe(409)
    expect((await service.claimEstimate(worker))?.job).toMatchObject({ requestId, presetDigest: changed.digest, attempts: 1 })
  })

  it('refuses a result for a request archived since the claim', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)
    await repository.setRequestsArchived([requestId], Date.now())

    const refused = await service.completeEstimate(claimed!.job.id, result(stored.digest), worker).catch((error: Response) => error.status)

    expect(refused).toBe(409)
    expect(await service.claimEstimate(worker)).toBeUndefined()
  })

  it('refuses a result for a claim a newer one replaced after its lease ran out', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const first = await service.claimEstimate(worker)
    vi.setSystemTime(Date.now() + ESTIMATE_LEASE_MS)
    const second = await service.claimEstimate(worker)

    const refused = await service.completeEstimate(first!.job.id, result(stored.digest), worker).catch((error: Response) => error.status)
    const model = await service.estimateModel(first!.job.id, worker).catch((error: Response) => error.status)

    expect([refused, model, second?.job.attempts]).toEqual([404, 404, 2])
    expect((await status(requestId))?.id).toBe(second?.job.id)
  })

  it('refuses a result or a failure once the lease ran out, before another claim takes the request', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)
    vi.setSystemTime(claimed!.job.leaseExpiresAt)

    const late = [
      await refusal(service.completeEstimate(claimed!.job.id, result(stored.digest), worker)),
      await refusal(service.failEstimate(claimed!.job.id, { code: 'timeout' }, worker)),
    ]

    expect(late).toEqual([409, 409])
    expect((await status(requestId))?.status).toBe('claimed')
  })

  it('refuses a claim once its request moves to a printer with a preset of its own, and claims it again with that one', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    await service.createInventoryItem('quotingPresets', preset({ id: 'x1-pla', name: 'X1 PLA', printerId: 'x1' }), admin)
    const requestId = await request('models/a.stl', { printerId: 'mk4' })
    const claimed = await service.claimEstimate(worker)
    expect(claimed?.job.presetId).toBe('pla')
    await repository.updateRequest(requestId, { printerId: 'x1' })

    const refused = [
      await refusal(service.estimateModel(claimed!.job.id, worker)),
      await refusal(service.completeEstimate(claimed!.job.id, result(stored.digest), worker)),
    ]

    expect(refused).toEqual([409, 409])
    expect((await service.claimEstimate(worker))?.job).toMatchObject({ requestId, presetId: 'x1-pla', attempts: 1 })
  })

  it('refuses a claim once its request moves to a resin printer', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl', { printerId: 'mk4' })
    const claimed = await service.claimEstimate(worker)
    await repository.updateRequest(requestId, { printerId: 'sla' })

    const refused = [
      await refusal(service.estimateModel(claimed!.job.id, worker)),
      await refusal(service.completeEstimate(claimed!.job.id, result(stored.digest), worker)),
      await refusal(service.failEstimate(claimed!.job.id, { code: 'engine_error' }, worker)),
    ]

    expect(refused).toEqual([409, 409, 409])
    expect((await status(requestId))?.status).toBe('claimed')
  })

  it('estimates a model again once it is replaced under the same file name, and refuses a claim on the old one', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await service.createLinkedRequest(
      { name: 'Bracket', quantity: 1, sourceUrl: 'https://makerworld.com/models/bracket', requestedPrintType: 'filament' },
      admin,
    )
    await attach(requestId, 'bracket.stl', 'solid first')
    const first = await service.claimEstimate(worker)
    await service.completeEstimate(first!.job.id, result(stored.digest), worker)
    expect(await service.claimEstimate(worker)).toBeUndefined()

    await attach(requestId, 'bracket.stl', 'solid second')
    const second = await service.claimEstimate(worker)
    expect(second?.job).toMatchObject({ requestId, modelPath: first!.job.modelPath, attempts: 1 })
    await attach(requestId, 'bracket.stl', 'solid third')

    expect(await refusal(service.completeEstimate(second!.job.id, result(stored.digest), worker))).toBe(404)
    expect((await service.claimEstimate(worker))?.job.requestId).toBe(requestId)
  })

  it('answers 404 for a claim another transaction deleted after the check, as a replacement does on PostgreSQL', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)
    const settle = repository.finishEstimateJob.bind(repository)
    // SQLite serializes writers, so the delete is run inside the check to stand for one that commits in between.
    vi.spyOn(repository, 'finishEstimateJob').mockImplementation(
      async (id, finish) =>
        await settle(id, (job, current) => {
          const outcome = finish(job, current)
          rawDatabase(repository.database).delete(estimateJobs).where(eq(estimateJobs.requestId, requestId)).run()
          return outcome
        }),
    )

    expect(await refusal(service.completeEstimate(claimed!.job.id, result(stored.digest), worker))).toBe(404)
  })

  it('archives a preset whose printer has since become a resin printer', async () => {
    await service.createInventoryItem('quotingPresets', preset({ printerId: 'mk4' }), admin)
    await repository.changeInventory('printers', (printers) =>
      printers.map((printer) => (printer.id === 'mk4' ? { ...printer, printType: 'resin' as const } : printer)),
    )

    await service.setInventoryItemArchived('quotingPresets', 'pla', true, admin)

    expect(await repository.listInventory('quotingPresets')).toMatchObject([{ id: 'pla', archived: true, printerId: 'mk4' }])
  })

  it('takes no workspace lock for a claim that finds nothing to do', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl', { printerId: 'sla' })
    // The lock is a write, so an idle worker's polls would otherwise each write a row and hold off every other writer.
    const lock = vi.spyOn(repository as unknown as { lockWorkspace: () => Promise<void> }, 'lockWorkspace')

    expect(await service.claimEstimate(worker)).toBeUndefined()
    expect(lock).not.toHaveBeenCalled()
    await request('models/b.stl')
    expect(await service.claimEstimate(worker)).toBeDefined()
    expect(lock).toHaveBeenCalledTimes(1)
  })

  it('serves no model for a claim already finished', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)
    await service.completeEstimate(claimed!.job.id, result(stored.digest), worker)

    expect(await service.estimateModel(claimed!.job.id, worker).catch((error: Response) => error.status)).toBe(409)
  })

  it('reaches an older request past a full page of newer ones with nothing to estimate', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const oldest = await request('models/old.stl')
    for (let index = 0; index < ESTIMATE_CANDIDATE_LIMIT; index++) {
      vi.setSystemTime(Date.now() + 1000)
      await request(`models/new-${index}.3mf`)
    }

    expect((await service.claimEstimate(worker))?.job.requestId).toBe(oldest)
  })

  it('serves a claim’s model only while its lease holds', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)

    expect(await service.estimateModel(claimed!.job.id, worker)).toBe('models/a.stl')
    vi.setSystemTime(claimed!.job.leaseExpiresAt)
    expect(await service.estimateModel(claimed!.job.id, worker).catch((error: Response) => error.status)).toBe(409)
  })

  it('keeps a failure final until the model or preset changes', async () => {
    const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    const claimed = await service.claimEstimate(worker)

    await service.failEstimate(claimed!.job.id, { code: 'timeout', detail: 'slicing took over 120 s' }, worker)

    expect(await status(requestId)).toMatchObject({ status: 'failed', failureCode: 'timeout', failureDetail: 'slicing took over 120 s' })
    expect(await service.claimEstimate(worker)).toBeUndefined()
    const again = await service.failEstimate(claimed!.job.id, { code: 'engine_error' }, worker).catch((error: Response) => error.status)
    expect(again).toBe(409)
    await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, filament: '{}' } }, admin)
    expect((await service.claimEstimate(worker))?.job.requestId).toBe(requestId)
  })

  it('gives a request up as abandoned once its claims run out too often', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    for (let attempt = 1; attempt <= MAX_ESTIMATE_ATTEMPTS; attempt++) {
      expect((await service.claimEstimate(worker))?.job.attempts).toBe(attempt)
      vi.setSystemTime(Date.now() + ESTIMATE_LEASE_MS)
    }
    publish.mockClear()

    expect(await service.claimEstimate(worker)).toBeUndefined()
    expect(await status(requestId)).toMatchObject({ status: 'failed', failureCode: 'abandoned' })
    expect(publish).toHaveBeenCalledWith('estimate.changed')
  })

  it('deletes a request’s estimate with the request', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    await service.claimEstimate(worker)

    await repository.deleteRequest(requestId)

    expect(await status(requestId)).toBeUndefined()
  })

  it('deletes a preset’s estimates with the preset, counting them first', async () => {
    await service.createInventoryItem('quotingPresets', preset(), admin)
    const requestId = await request('models/a.stl')
    await service.claimEstimate(worker)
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
    const claimed = await service.claimEstimate(worker)
    const other = await database.createWorkspace({ id: admin.id }, 'Other')
    const otherService = serviceFor(await database.scoped(other.id))
    await otherService.createInventoryItem('quotingPresets', preset(), admin)

    expect(await otherService.claimEstimate(worker)).toBeUndefined()
    expect(await otherService.estimateModel(claimed!.job.id, worker).catch((error: Response) => error.status)).toBe(404)
    const refused = await otherService
      .completeEstimate(claimed!.job.id, result(claimed!.job.presetDigest), worker)
      .catch((error: Response) => error.status)
    expect(refused).toBe(404)
  })

  describe('what the operator sees', () => {
    const member: Identity = { id: 'member', email: 'member@example.com', name: 'Mo Member', role: 'requester' }
    const finish = async (digest: string, figures = result(digest)) => {
      const claimed = await service.claimEstimate(worker)
      await service.completeEstimate(claimed!.job.id, { ...figures, presetDigest: digest }, worker)
      return claimed!.job
    }
    /** Records a plate holding only `requestId`, as a slicer file measured it. */
    const recordPlate = async (requestId: string, grams: number, minutes: number) => {
      const plate = await service.createPlate(
        { printerId: 'mk4', otherStuff: false, items: [{ requestId, status: 'todo', copies: 1 }] },
        admin,
      )
      await service.recordPlate(
        {
          plateId: plate.id,
          minutes,
          materials: [{ consumableId: 'pla-roll' }],
          objects: [{ requestId, amounts: [grams] }],
          overhead: [0],
        },
        admin,
      )
    }

    beforeEach(async () => {
      await repository.setSetting(USAGE_TRACKING_SETTING, true)
      await repository.changeInventory('consumables', () => [{ id: 'pla-roll', kind: 'filament', name: 'PLA', pricePerKg: 20 }])
    })

    it('reports each preset’s estimates and how far they land from the recorded plates of the same prints', async () => {
      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      const failing = await request('models/failing.stl', { printerId: 'mk4' })
      const claimedFailing = await service.claimEstimate(worker)
      await service.failEstimate(claimedFailing!.job.id, { code: 'invalid_preset' }, worker)
      const sliced = await request('models/sliced.stl', { printerId: 'mk4' })
      await finish(stored.digest, { ...result(stored.digest), seconds: 3_600, grams: 20 })
      await recordPlate(sliced, 25, 50)

      const report = await service.slicerEstimateReport(admin)

      expect(failing).not.toBe(sliced)
      expect(report.presets).toEqual([
        {
          presetId: 'pla',
          estimated: 1,
          failed: { invalid_preset: 1 },
          accuracy: {
            slicer: { prints: 1, minutes: { median: 0.2, p90: 0.2 }, material: { median: 0.2, p90: 0.2 } },
            geometry: expect.objectContaining({ prints: 1 }),
          },
          // The model was never measured, so geometry has no figure for the print to pair with.
          paired: { minutes: { prints: 0 }, material: { prints: 0 } },
        },
      ])
    })

    it('stops measuring an estimate once its request’s model is replaced under another name', async () => {
      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      const id = await request('models/first.stl', { printerId: 'mk4' })
      await finish(stored.digest)
      await recordPlate(id, 25, 50)
      expect((await service.slicerEstimateReport(admin)).presets[0].accuracy.slicer.prints).toBe(1)

      await attach(id, 'second.stl', 'solid second')

      const [report] = (await service.slicerEstimateReport(admin)).presets
      expect(report.accuracy).toEqual({ slicer: { prints: 0 }, geometry: { prints: 0 } })
      expect(await service.requestSlicerEstimate(id, admin)).toMatchObject({ status: 'waiting' })
    })

    it('measures the geometry estimate on the same recorded prints as the preset, and no others', async () => {
      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      const sliced = await request('models/sliced.stl', { printerId: 'mk4' })
      await repository.setModelDimensions(sliced, { widthMm: 20, depthMm: 20, heightMm: 20 }, 8_000, 2_400)
      await finish(stored.digest, { ...result(stored.digest), seconds: 3_600, grams: 20 })
      await recordPlate(sliced, 25, 50)
      const alone = await service.calibrationReport()
      // A recorded print the preset never estimated: the calibration counts it, the preset's comparison must not.
      await service.setInventoryItemArchived('quotingPresets', stored.id, true, admin)
      const unestimated = await request('models/unestimated.stl', { printerId: 'mk4' })
      await repository.setModelDimensions(unestimated, { widthMm: 40, depthMm: 40, heightMm: 40 }, 30_000, 9_000)
      await recordPlate(unestimated, 5, 400)
      await service.setInventoryItemArchived('quotingPresets', stored.id, false, admin)

      const [report] = (await service.slicerEstimateReport(admin)).presets

      expect(alone.error.calibrated).toMatchObject({ prints: 1, minutes: expect.anything(), material: expect.anything() })
      expect((await service.calibrationReport()).error.calibrated.prints).toBe(2)
      expect(report.accuracy).toEqual({
        slicer: { prints: 1, minutes: { median: 0.2, p90: 0.2 }, material: { median: 0.2, p90: 0.2 } },
        geometry: alone.error.calibrated,
      })
      // The one print both measured pairs the two medians.
      expect(report.paired).toEqual({
        minutes: { prints: 1, slicer: 0.2, geometry: alone.error.calibrated.minutes!.median },
        material: { prints: 1, slicer: 0.2, geometry: alone.error.calibrated.material!.median },
      })
    })

    it('measures the geometry estimate on each print as new work, calibrated without its request’s own plates', async () => {
      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      const sliced = await request('models/sliced.stl', { printerId: 'mk4', quantity: 5 })
      await repository.setModelDimensions(sliced, { widthMm: 60, depthMm: 60, heightMm: 10 }, 36_000, 9_600)
      await finish(stored.digest, { ...result(stored.digest), seconds: 3_600, grams: 20 })
      // Five plates of the one model fit the printer's rate and the waste allowance to that model alone.
      for (let printed = 0; printed < 5; printed += 1) await recordPlate(sliced, 25, 120)
      const pricing = await service.calibrationReport()

      const [report] = (await service.slicerEstimateReport(admin)).presets

      expect(pricing.printers.find(({ id }) => id === 'mk4')).toMatchObject({ source: 'calibrated', prints: 5 })
      expect(pricing.error.calibrated.minutes!.median).toBeLessThan(pricing.error.uncalibrated.minutes!.median)
      // No other request's plates are left to fit on, so the request is estimated as the default would estimate it.
      expect(report.accuracy.geometry).toEqual(pricing.error.uncalibrated)
    })

    it('leaves out estimates made with a preset’s earlier profiles', async () => {
      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      const sliced = await request('models/sliced.stl', { printerId: 'mk4' })
      await finish(stored.digest)
      await recordPlate(sliced, 25, 50)

      await service.updateInventoryItem(
        'quotingPresets',
        { ...stored, profiles: { ...profiles, process: '{"layer_height":"0.3"}' } },
        admin,
      )
      const [report] = (await service.slicerEstimateReport(admin)).presets

      expect(report).toMatchObject({ estimated: 0, failed: {}, accuracy: { slicer: { prints: 0 }, geometry: { prints: 0 } } })
    })

    it('shows a request’s estimate for the model and preset it has now', async () => {
      const requestId = await request('models/a.stl', { printerId: 'mk4' })
      expect(await service.requestSlicerEstimate(requestId, admin)).toBeNull()

      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      expect(await service.requestSlicerEstimate(requestId, admin)).toEqual({ presetId: 'pla', status: 'waiting' })

      const claimed = await service.claimEstimate(worker)
      expect(await service.requestSlicerEstimate(requestId, admin)).toEqual({ presetId: 'pla', status: 'slicing' })

      await service.completeEstimate(claimed!.job.id, result(stored.digest), worker)
      expect(await service.requestSlicerEstimate(requestId, admin)).toEqual({
        presetId: 'pla',
        status: 'done',
        seconds: 2430,
        grams: 24.9,
        engineVersion: '2.5.4',
        completedAt: Date.now(),
      })

      await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, process: '{}' } }, admin)
      expect(await service.requestSlicerEstimate(requestId, admin)).toEqual({ presetId: 'pla', status: 'waiting' })
    })

    it('shows why a request was not estimated', async () => {
      await service.createInventoryItem('quotingPresets', preset(), admin)
      const requestId = await request('models/a.stl')
      const claimed = await service.claimEstimate(worker)
      await service.failEstimate(claimed!.job.id, { code: 'unsupported_model', detail: 'larger than the bed' }, worker)

      expect(await service.requestSlicerEstimate(requestId, admin)).toEqual({
        presetId: 'pla',
        status: 'failed',
        failureCode: 'unsupported_model',
      })
    })

    it('shows only admins what the slicer estimated', async () => {
      await service.createInventoryItem('quotingPresets', preset(), admin)
      const requestId = await request('models/a.stl')

      const refusals = await Promise.all([
        refusal(service.slicerEstimateReport(member)),
        refusal(service.requestSlicerEstimate(requestId, member)),
        refusal(service.slicerEstimateReport(worker)),
        refusal(service.requestSlicerEstimate(requestId, worker)),
      ])

      expect(refusals).toEqual([403, 403, 403, 403])
    })

    it('answers 404 for the estimate of a request that does not exist', async () => {
      await service.createInventoryItem('quotingPresets', preset(), admin)

      expect(await refusal(service.requestSlicerEstimate('missing', admin))).toBe(404)
    })

    it('keeps each workspace’s estimates to itself', async () => {
      const [stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
      const requestId = await request('models/a.stl')
      await finish(stored.digest)
      const other = await database.createWorkspace({ id: admin.id }, 'Other')
      const otherService = serviceFor(await database.scoped(other.id))
      await otherService.createInventoryItem('quotingPresets', preset(), admin)

      expect(await refusal(otherService.requestSlicerEstimate(requestId, admin))).toBe(404)
      expect((await otherService.slicerEstimateReport(admin)).presets).toMatchObject([{ presetId: 'pla', estimated: 0 }])
    })
  })
})
