import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { user } from '../db/schema'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, PRICE_CALCULATOR_SETTING } from './priceCalculator'
import { PRINT_TYPE_SETTING } from './printTypes'
import type { QuotingPreset } from './quotingPresets'
import { DEFAULT_REQUEST_FORM_SETTINGS, REQUEST_FORM_SETTING } from './requestForm'
import { ESTIMATE_LEASE_MS } from './slicerEstimates'
import { isGuestClaimId, MIN_PUBLIC_QUOTE_PRINTS, SLICER_QUOTE_WAIT_MS } from './slicerQuotes'
import { STLQuestService } from './services'
import type { Identity } from './types'
import { USAGE_TRACKING_SETTING } from './usageTracking'

const admin: Identity = { id: 'admin', email: 'admin@example.com', name: 'Ada Admin', role: 'admin' }
const member: Identity = { id: 'member', email: 'member@example.com', name: 'Mo Member', role: 'requester' }
/** The identity a slicer worker's token acts with, as `apiWorkspace` builds it for the admin who made the token. */
const worker: Identity = { ...admin, role: 'requester', estimateWorker: true }
const profiles = { machine: '{"printer_model":"MK4"}', process: '{"layer_height":"0.2"}', filament: '{"filament_type":["PLA"]}' }
const preset = (extra: Partial<QuotingPreset> = {}): QuotingPreset => ({
  id: 'pla',
  name: 'Any PLA',
  engine: 'orcaslicer',
  profiles,
  digest: '',
  ...extra,
})
const result = (presetDigest: string) => ({ seconds: 2430, grams: 24.9, engineVersion: '2.5.4', presetDigest })
const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'USD' as const }
const open = { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true }
const measured = { dimensions: { widthMm: 20, depthMm: 20, heightMm: 20 }, volumeMm3: 20 ** 3, surfaceAreaMm2: 6 * 20 ** 2 }

describe('slicer quotes', () => {
  let root: string
  let database: DrizzleRepository
  let repository: DrizzleRepository
  let service: STLQuestService
  let stored: QuotingPreset
  let staging: UploadStaging
  let uploads = 0
  let printed = 0
  const capture = vi.fn()

  const serviceFor = (scoped: DrizzleRepository) =>
    new STLQuestService(
      scoped,
      new LocalAssetStore(path.join(root, 'assets')),
      staging,
      { publish: vi.fn() },
      { capture, exception: async () => undefined },
      { remove: async () => undefined },
    )
  const refusal = async (pending: Promise<unknown>) => await pending.then(() => 200).catch((error: Response) => error.status)

  /**
   * Estimates and records `prints` requests of the public preset, each landing exactly on its plate, with the model
   * measured as the asset worker leaves it, so the geometry estimate has figures for the gate to compare with.
   */
  async function provePreset(prints: number, scoped = repository, scopedService = service) {
    for (const print of Array.from({ length: prints }, () => (printed += 1))) {
      const requestId = await scoped.createRequest({
        name: `print-${print}`,
        fileName: `print-${print}.stl`,
        filePath: `models/print-${print}.stl`,
        quantity: 1,
        ownerUserId: admin.id,
        printerId: 'mk4',
      })
      await scoped.setModelDimensions(requestId, measured.dimensions, measured.volumeMm3, measured.surfaceAreaMm2)
      const claimed = await scopedService.claimEstimate(worker)
      await scopedService.completeEstimate(claimed!.job.id, result(claimed!.preset.digest), worker)
      const plate = await scopedService.createPlate(
        { printerId: 'mk4', otherStuff: false, items: [{ requestId, status: 'todo', copies: 1 }] },
        admin,
      )
      await scopedService.recordPlate(
        {
          plateId: plate.id,
          minutes: 2430 / 60,
          materials: [{ consumableId: 'pla-roll' }],
          objects: [{ requestId, amounts: [24.9] }],
          overhead: [0],
        },
        admin,
      )
    }
  }
  /** A visitor's measured upload to the public form, as the asset worker leaves it. */
  async function guestUpload(fileName = 'cube.stl', scopedService = service) {
    const id = `00000000-0000-4000-8000-${String((uploads += 1)).padStart(12, '0')}`
    await scopedService.startGuestUpload({ id, fileName, bytes: 100, client: `visitor-${uploads}` })
    await scopedService.measureGuestUpload(id, measured)
    return id
  }
  const quote = async (uploadId: string, scopedService = service) =>
    await scopedService.quotePublicRequest({ uploadId, printType: 'filament', quantity: 1 })

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-slicer-quotes-'))
    staging = new UploadStaging(path.join(root, 'staging'))
    await staging.initialize()
    database = await DrizzleRepository.create(createDatabase(':memory:'))
    const now = new Date()
    await database.database
      .insert(user)
      .values({ ...admin, emailVerified: true, createdAt: now, updatedAt: now, role: 'requester' })
      .run()
    const workspace = await database.createWorkspace({ id: admin.id }, 'Home')
    repository = await database.scoped(workspace.id)
    service = serviceFor(repository)
    await prepare(repository)
    ;[stored] = await service.createInventoryItem('quotingPresets', preset(), admin)
    capture.mockClear()
  })

  async function prepare(scoped: DrizzleRepository) {
    await scoped.changeInventory('printers', () => [{ id: 'mk4', name: 'MK4', printType: 'filament' }])
    await scoped.changeInventory('consumables', () => [{ id: 'pla-roll', kind: 'filament', name: 'PLA', pricePerKg: 20 }])
    await scoped.setSetting(USAGE_TRACKING_SETTING, true)
    await scoped.setSetting(PRINT_TYPE_SETTING, 'filament')
    await scoped.setSetting(PRICE_CALCULATOR_SETTING, rates)
    await scoped.setSetting(REQUEST_FORM_SETTING, open)
  }

  afterEach(async () => {
    vi.useRealTimers()
    await database.close()
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  it('keeps the setting off until an admin turns it on, and to admins alone', async () => {
    expect((await service.slicerEstimateReport(admin)).quotes).toEqual({
      enabled: false,
      gate: { status: 'few_prints', presetId: 'pla', prints: 0 },
    })
    expect(await refusal(service.saveSlicerQuoteSettings({ enabled: true }, member))).toBe(403)
    expect(await refusal(service.saveSlicerQuoteSettings({ enabled: true }, worker))).toBe(403)

    expect(await service.saveSlicerQuoteSettings({ enabled: true }, admin)).toEqual({ enabled: true })
    expect((await service.slicerEstimateReport(admin)).quotes.enabled).toBe(true)
  })

  it('asks for no slicer estimate while the setting is off or the preset has too few verified prints', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS - 1)
    expect(await service.requestGuestEstimate(await guestUpload())).toBe(false)

    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    expect((await service.slicerEstimateReport(admin)).quotes.gate).toEqual({
      status: 'few_prints',
      presetId: 'pla',
      prints: MIN_PUBLIC_QUOTE_PRINTS - 1,
    })
    const unproved = await guestUpload()
    expect(await service.requestGuestEstimate(unproved)).toBe(false)
    expect(await quote(unproved)).toMatchObject({ status: 'quoted', quote: { source: 'geometry' } })
    expect(await service.claimEstimateWork(worker)).toBeUndefined()

    await provePreset(1)
    expect(await service.requestGuestEstimate(unproved)).toBe(true)
  })

  it('prices a public quote from the worker’s estimate of the upload once the preset proved itself', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    expect((await service.slicerEstimateReport(admin)).quotes.gate).toEqual({ status: 'ready', presetId: 'pla' })
    const geometry = await quote(await guestUpload())
    const uploadId = await guestUpload()
    expect(await service.requestGuestEstimate(uploadId)).toBe(true)

    expect(await quote(uploadId)).toEqual({ status: 'estimating' })
    const claimed = await service.claimEstimateWork(worker)
    expect(claimed).toMatchObject({ claim: { attempts: 1, format: 'stl', leaseExpiresAt: Date.now() + SLICER_QUOTE_WAIT_MS } })
    expect(isGuestClaimId(claimed!.claim.id)).toBe(true)
    expect(await service.guestEstimateUpload(claimed!.claim.id, worker)).toBe(uploadId)
    expect(await quote(uploadId)).toEqual({ status: 'estimating' })

    await service.completeGuestEstimate(claimed!.claim.id, { ...result(stored.digest), seconds: 7_200, grams: 80 }, worker)
    const sliced = await quote(uploadId)

    expect(sliced).toMatchObject({ status: 'quoted', quote: { source: 'slicer' } })
    expect(geometry).toMatchObject({ status: 'quoted', quote: { source: 'geometry' } })
    expect(sliced.status === 'quoted' && sliced.quote!.total).not.toBe(geometry.status === 'quoted' && geometry.quote!.total)
    expect(capture).toHaveBeenCalledWith('server', 'public_quote_shown', expect.objectContaining({ estimate_source: 'slicer' }))
  })

  it('claims a waiting upload ahead of any request, and a request once no visitor waits', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const uploadId = await guestUpload()
    await service.requestGuestEstimate(uploadId)
    await repository.createRequest({
      name: 'queued',
      fileName: 'queued.stl',
      filePath: 'models/queued.stl',
      quantity: 1,
      ownerUserId: admin.id,
    })

    const first = await service.claimEstimateWork(worker)
    const second = await service.claimEstimateWork(worker)

    expect(isGuestClaimId(first!.claim.id)).toBe(true)
    expect(isGuestClaimId(second!.claim.id)).toBe(false)
    expect(second!.claim.leaseExpiresAt).toBe(Date.now() + ESTIMATE_LEASE_MS)
  })

  it('falls back to geometry, labelled, once the wait runs out, and refuses the late result', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const uploadId = await guestUpload()
    await service.requestGuestEstimate(uploadId)
    const claimed = await service.claimEstimateWork(worker)

    vi.setSystemTime(Date.now() + SLICER_QUOTE_WAIT_MS)

    expect(await quote(uploadId)).toMatchObject({ status: 'quoted', quote: { source: 'slicer_unavailable' } })
    expect(await refusal(service.completeGuestEstimate(claimed!.claim.id, result(stored.digest), worker))).toBe(409)
    expect(await refusal(service.guestEstimateUpload(claimed!.claim.id, worker))).toBe(409)
    expect(await service.claimEstimateWork(worker)).toBeUndefined()
  })

  it('falls back to geometry, labelled, once the worker fails, and as soon as the setting is off', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const failing = await guestUpload()
    await service.requestGuestEstimate(failing)
    const claimed = await service.claimEstimateWork(worker)
    expect(await service.failGuestEstimate(claimed!.claim.id, { code: 'unsupported_model' }, worker)).toMatchObject({
      status: 'failed',
      failureCode: 'unsupported_model',
    })
    expect(await quote(failing)).toMatchObject({ status: 'quoted', quote: { source: 'slicer_unavailable' } })

    const waiting = await guestUpload()
    await service.requestGuestEstimate(waiting)
    await service.saveSlicerQuoteSettings({ enabled: false }, admin)
    expect(await quote(waiting)).toMatchObject({ status: 'quoted', quote: { source: 'geometry' } })
    expect(await service.claimEstimateWork(worker)).toBeUndefined()
  })

  it('takes a claimed upload back from the worker once slicer quotes go off or the form closes', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const switchedOff = await guestUpload()
    await service.requestGuestEstimate(switchedOff)
    const first = await service.claimEstimateWork(worker)
    await service.saveSlicerQuoteSettings({ enabled: false }, admin)
    expect(await refusal(service.guestEstimateUpload(first!.claim.id, worker))).toBe(409)
    expect(await refusal(service.completeGuestEstimate(first!.claim.id, result(stored.digest), worker))).toBe(409)

    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const closed = await guestUpload()
    await service.requestGuestEstimate(closed)
    const second = await service.claimEstimateWork(worker)
    expect(second?.claim.id).toMatch(/^guest-/)
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, showPrices: false })
    expect(await refusal(service.guestEstimateUpload(second!.claim.id, worker))).toBe(409)
    expect(await refusal(service.failGuestEstimate(second!.claim.id, { code: 'engine_error' }, worker))).toBe(409)
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    // With prices back while its lease still runs, the claim holds again.
    expect(await refusal(service.guestEstimateUpload(second!.claim.id, worker))).toBe(200)
  })

  it('refuses a result sliced with other profiles, and one for a preset that changed since the claim', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const uploadId = await guestUpload()
    await service.requestGuestEstimate(uploadId)
    const claimed = await service.claimEstimateWork(worker)

    expect(await refusal(service.completeGuestEstimate(claimed!.claim.id, result('other'), worker))).toBe(409)
    await service.updateInventoryItem('quotingPresets', { ...stored, profiles: { ...profiles, process: '{}' } }, admin)
    expect(await refusal(service.completeGuestEstimate(claimed!.claim.id, result(stored.digest), worker))).toBe(409)
    expect(await quote(uploadId)).toMatchObject({ status: 'quoted', quote: { source: 'slicer_unavailable' } })
  })

  it('asks for no estimate of a model the worker would have to convert first', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)

    expect(await service.requestGuestEstimate(await guestUpload('bracket.3mf'))).toBe(false)
    expect(await service.requestGuestEstimate(await guestUpload('bracket.obj'))).toBe(true)
  })

  it('stores the quote the form showed with the request, and the fallback for one sent before the estimate came', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const stage = async (id: string) => {
      const partPath = staging.uploadPart(id)
      await fs.promises.writeFile(partPath, 'solid cube\nendsolid cube\n')
      return { partPath, copy: true }
    }
    const submit = async (uploadId: string, email: string) => {
      const sent = await service.submitPublicRequest(
        { model: { uploadId }, printType: 'filament', quantity: 1, contact: { name: 'Visitor', email } },
        `hash-${email}`,
        stage,
      )
      return (await repository.getRequest((sent as { requestId: string }).requestId))?.quote
    }
    const waiting = await guestUpload()
    await service.requestGuestEstimate(waiting)
    const done = await guestUpload()
    await service.requestGuestEstimate(done)
    // The longest-waiting upload is claimed first, so `waiting` is claimed and left unanswered.
    await service.claimEstimateWork(worker)
    const claimed = await service.claimEstimateWork(worker)
    await service.completeGuestEstimate(claimed!.claim.id, result(stored.digest), worker)
    const shown = await quote(done)

    expect(shown).toMatchObject({ quote: { source: 'slicer' } })
    expect(await submit(done, 'done@example.com')).toEqual({ ...(shown as { quote: object }).quote, quantity: 1 })
    expect(await submit(waiting, 'waiting@example.com')).toMatchObject({ source: 'slicer_unavailable' })
  })

  it('keeps each workspace’s guest estimates to itself', async () => {
    await provePreset(MIN_PUBLIC_QUOTE_PRINTS)
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    const uploadId = await guestUpload()
    await service.requestGuestEstimate(uploadId)
    const other = await database.createWorkspace({ id: admin.id }, 'Other')
    const otherRepository = await database.scoped(other.id)
    const otherService = serviceFor(otherRepository)
    await prepare(otherRepository)
    await otherService.createInventoryItem('quotingPresets', preset(), admin)
    await otherService.saveSlicerQuoteSettings({ enabled: true }, admin)

    expect(await otherService.claimEstimateWork(worker)).toBeUndefined()
    const claimed = await service.claimEstimateWork(worker)
    expect(await refusal(otherService.guestEstimateUpload(claimed!.claim.id, worker))).toBe(404)
    expect(await refusal(otherService.completeGuestEstimate(claimed!.claim.id, result(stored.digest), worker))).toBe(404)
    expect(await otherRepository.guestEstimate(uploadId)).toBeUndefined()
  })
})
