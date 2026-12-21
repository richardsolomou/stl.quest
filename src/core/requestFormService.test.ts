import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import type { Consumable } from './consumables'
import { EMAIL_LOGO_SETTING } from './email'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, PRICE_CALCULATOR_SETTING } from './priceCalculator'
import { PRINT_TYPE_SETTING } from './printTypes'
import { DEFAULT_REQUEST_FORM_SETTINGS, PUBLIC_UPLOAD_LIMITS, quotePublicRequest, REQUEST_FORM_SETTING } from './requestForm'
import { server as serverText } from './i18n/en/server'
import { STLQuestService } from './services'
import type { Identity } from './types'

const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
const requester: Identity = { id: 'requester', email: 'someone@example.com', name: 'Someone', role: 'requester' }
const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'USD' as const, markupPercent: 80 }
const pla: Consumable = { id: 'pla', kind: 'filament', name: 'PLA · Red', colour: { name: 'Red', hex: '#ff0000' }, pricePerKg: 22 }
const resin: Consumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.1 }
const open = { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true, priceNote: 'Confirmed by Ada before printing.' }
const uploadId = '6f1c9a52-8b0e-4f4d-9a57-3c1e0d2b7a11'
const cube = { uploadId, printType: 'filament' as const, quantity: 2 }
const measured = { dimensions: { widthMm: 20, depthMm: 20, heightMm: 20 }, volumeMm3: 20 ** 3, surfaceAreaMm2: 6 * 20 ** 2 }

describe('public request form', () => {
  let root: string
  let repository: DrizzleRepository
  let service: STLQuestService
  const capture = vi.fn()
  const publish = vi.fn()

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-request-form-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    const assets = new LocalAssetStore(path.join(root, 'assets'))
    const staging = new UploadStaging(path.join(root, 'staging'))
    await Promise.all([assets.initialize(), staging.initialize()])
    capture.mockClear()
    publish.mockClear()
    service = new STLQuestService(
      repository,
      assets,
      staging,
      { publish },
      { capture, exception: async () => undefined },
      { remove: async () => undefined },
    )
    await repository.setSetting(PRINT_TYPE_SETTING, 'filament')
    await repository.setSetting(PRICE_CALCULATOR_SETTING, rates)
    await repository.changeInventory('consumables', () => [pla, resin])
  })

  afterEach(async () => {
    await repository.close()
    await fs.promises.rm(root, { recursive: true })
  })

  it('answers as a missing workspace while the form is closed', async () => {
    await expect(service.publicRequestForm()).rejects.toMatchObject({ status: 404 })
    await expect(service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 100, client: 'visitor' })).rejects.toMatchObject({
      status: 404,
    })
    await expect(service.quotePublicRequest(cube)).rejects.toMatchObject({ status: 404 })
    await expect(service.publicModel(uploadId)).rejects.toMatchObject({ status: 404 })
  })

  it('opens without prices when the form shows none, and gives no price anywhere', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, showPrices: false })

    expect(await service.publicRequestForm()).toMatchObject({ showPrices: false, priceNote: '' })
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 100, client: 'visitor' }, 0)
    await service.measureGuestUpload(uploadId, measured, 1)
    await expect(service.quotePublicRequest(cube, 2)).rejects.toMatchObject({ status: 404 })
    expect(capture).not.toHaveBeenCalled()
  })

  it('shows no prices until the workspace saves its pricing, so default rates never quote', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    await repository.deleteSetting(PRICE_CALCULATOR_SETTING)

    expect(await service.publicRequestForm()).toMatchObject({ showPrices: false, priceNote: '' })
    await expect(service.quotePublicRequest(cube)).rejects.toMatchObject({ status: 404 })
  })

  it('shows what the workspace prints and in which materials, with no prices of its own', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)

    expect(await service.publicRequestForm()).toEqual({
      printTypes: ['filament'],
      materials: [{ id: 'pla', printType: 'filament', name: 'PLA · Red', colourHex: '#ff0000' }],
      showPrices: true,
      priceNote: 'Confirmed by Ada before printing.',
      accentColor: '',
    })
  })

  it("shows the form in the workspace's accent colour, under its logo", async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, accentColor: '#1f5fd1' })
    await repository.setSetting(EMAIL_LOGO_SETTING, { contentType: 'image/png', data: 'iVBORw0KGgo=' })

    expect(await service.publicRequestForm()).toMatchObject({ accentColor: '#1f5fd1', logo: 'data:image/png;base64,iVBORw0KGgo=' })
  })

  it('takes only model files within the size limit', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)

    await expect(service.startGuestUpload({ id: uploadId, fileName: 'cube.zip', bytes: 100, client: 'visitor' })).rejects.toMatchObject({
      status: 415,
    })
    await expect(
      service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: PUBLIC_UPLOAD_LIMITS.maxBytes + 1, client: 'visitor' }),
    ).rejects.toMatchObject({ status: 413 })
    expect(await repository.guestUpload(uploadId, 0)).toBeUndefined()
  })

  it('refuses uploads once the workspace holds its cap of unexpired ones', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    for (let index = 0; index < PUBLIC_UPLOAD_LIMITS.perWorkspace.uploads; index++)
      await service.startGuestUpload({ id: `upload-${index}`, fileName: 'cube.stl', bytes: 1, client: `visitor-${index}` }, 0)

    await expect(service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 1, client: 'visitor' }, 1)).rejects.toMatchObject({
      status: 429,
    })
    await expect(
      service
        .startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 1, client: 'visitor' }, 1)
        .catch(async (error: Response) => await error.text()),
    ).resolves.toBe(serverText.publicUpload.workspaceBusy)
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 1, client: 'visitor' }, PUBLIC_UPLOAD_LIMITS.idleMs)
  })

  it('refuses a visitor who already holds its share of the workspace uploads', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    for (let index = 0; index < PUBLIC_UPLOAD_LIMITS.perClient.held; index++)
      await service.startGuestUpload({ id: `upload-${index}`, fileName: 'cube.stl', bytes: 1, client: 'visitor' }, 0)

    const refused = await service
      .startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 1, client: 'visitor' }, 1)
      .catch((error: Response) => error)
    expect(refused).toMatchObject({ status: 429 })
    expect(await (refused as Response).text()).toBe(serverText.publicUpload.tooMany)
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 1, client: 'another visitor' }, 1)
  })

  it('lets an upload that stops arriving expire, and keeps a measured one for hours', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    const { idleMs, ttlMs } = PUBLIC_UPLOAD_LIMITS
    await service.startGuestUpload({ id: 'stalled', fileName: 'cube.stl', bytes: 1, client: 'visitor' }, 0)
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 1, client: 'visitor' }, 0)

    // A slow connection takes minutes over one chunk, so an upload waits at least ten for the next.
    expect(idleMs).toBeGreaterThanOrEqual(10 * 60_000)
    expect(await service.keepGuestUploadAlive(uploadId, idleMs - 1)).toBe(true)
    expect(await repository.guestUpload('stalled', idleMs)).toBeUndefined()
    expect(await service.keepGuestUploadAlive('stalled', idleMs)).toBe(false)
    expect(await service.measureGuestUpload(uploadId, measured, 2 * idleMs - 2)).toBe(true)
    expect(await service.publicModel(uploadId, 2 * idleMs - 2 + ttlMs - 1)).not.toBeNull()
    expect(await service.publicModel(uploadId, 2 * idleMs - 2 + ttlMs)).toBeNull()
  })

  it('quotes a measured upload at the workspace rates and records that a quote was shown', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, minimumOrderPrice: 1_000 })
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 100, client: 'visitor' }, 0)
    expect(await service.quotePublicRequest(cube, 1)).toEqual({ status: 'expired' })
    expect(await service.publicModel(uploadId, 1)).toBeNull()

    expect(await service.measureGuestUpload(uploadId, measured, 1)).toBe(true)
    const answer = await service.quotePublicRequest(cube, 2)

    expect(await service.publicModel(uploadId, 2)).toEqual({ fileName: 'cube.stl', dimensions: measured.dimensions })
    expect(answer).toEqual({
      status: 'quoted',
      quote: quotePublicRequest(
        { rates, consumables: [pla, resin], equipment: [], form: { minimumOrderPrice: 1_000, priceRoundingStep: 0 } },
        { ...cube, geometry: { volumeMm3: measured.volumeMm3, surfaceAreaMm2: measured.surfaceAreaMm2, heightMm: 20 } },
      ),
    })
    expect(answer).toMatchObject({ quote: { currency: 'USD', total: 1_000, minimumApplied: true } })
    expect(capture).toHaveBeenCalledWith('server', 'public_quote_shown', {
      print_type: 'filament',
      quantity: 2,
      minimum_applied: true,
      estimate_source: 'geometry',
    })
  })

  it('stops quoting an upload once it expires', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 100, client: 'visitor' }, 0)
    await service.measureGuestUpload(uploadId, measured, 1)

    expect(await service.quotePublicRequest(cube, 1 + PUBLIC_UPLOAD_LIMITS.ttlMs)).toEqual({ status: 'expired' })
    expect(await service.publicModel(uploadId, 1 + PUBLIC_UPLOAD_LIMITS.ttlMs)).toBeNull()
    expect(capture).not.toHaveBeenCalled()
  })

  it('gives no price for a model with no closed volume', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)
    await service.startGuestUpload({ id: uploadId, fileName: 'sheet.stl', bytes: 100, client: 'visitor' }, 0)
    await service.measureGuestUpload(uploadId, { dimensions: measured.dimensions }, 1)

    expect(await service.quotePublicRequest(cube, 2)).toEqual({ status: 'quoted', quote: null })
    expect(capture).not.toHaveBeenCalled()
  })

  it('refuses a print type the workspace does not offer', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, open)

    await expect(service.quotePublicRequest({ ...cube, printType: 'resin' })).rejects.toMatchObject({ status: 400 })
    expect(capture).not.toHaveBeenCalled()
  })

  it('lets only admins read and change the settings', async () => {
    await expect(service.requestFormSettings(requester)).rejects.toMatchObject({ status: 403 })
    await expect(service.saveRequestFormSettings(requester, open)).rejects.toMatchObject({ status: 403 })
    expect(await repository.getSetting(REQUEST_FORM_SETTING)).toBeUndefined()
  })

  it('saves the settings and tells open boards that settings changed', async () => {
    await service.saveRequestFormSettings(admin, open)

    expect(await service.requestFormSettings(admin)).toEqual({ settings: open, pricingSaved: true })
    expect(publish).toHaveBeenCalledWith('settings.changed')
  })

  it('keeps the stored accent and sites when a save leaves them out, as a tab opened before they existed does', async () => {
    await service.saveRequestFormSettings(admin, { ...open, accentColor: '#1f5fd1', embedOrigins: ['https://shop.example'] })
    const { accentColor: _, embedOrigins: __, ...earlier } = open
    await service.saveRequestFormSettings(admin, { ...earlier, priceNote: 'Excludes shipping.' })

    expect(await repository.getSetting(REQUEST_FORM_SETTING)).toMatchObject({
      priceNote: 'Excludes shipping.',
      accentColor: '#1f5fd1',
      embedOrigins: ['https://shop.example'],
    })
  })

  it('saves a daily submission limit, and keeps it when a save leaves it out', async () => {
    await service.saveRequestFormSettings(admin, { ...open, dailySubmissionLimit: 5 })
    expect(await repository.getSetting(REQUEST_FORM_SETTING)).toMatchObject({ dailySubmissionLimit: 5 })

    const { dailySubmissionLimit: _, ...earlier } = open
    await service.saveRequestFormSettings(admin, earlier)
    expect(await repository.getSetting(REQUEST_FORM_SETTING)).toMatchObject({ dailySubmissionLimit: 5 })
  })

  it('refuses settings a browser could not apply, such as a site that is not an origin', async () => {
    await expect(service.saveRequestFormSettings(admin, { ...open, embedOrigins: ['https://shop.example/order'] })).rejects.toMatchObject({
      status: 400,
    })
    await expect(service.saveRequestFormSettings(admin, { ...open, accentColor: 'red' })).rejects.toMatchObject({ status: 400 })
    expect(await repository.getSetting(REQUEST_FORM_SETTING)).toBeUndefined()
  })

  it('reports a workspace that has not saved its pricing', async () => {
    await repository.deleteSetting(PRICE_CALCULATOR_SETTING)

    expect(await service.requestFormSettings(admin)).toEqual({ settings: DEFAULT_REQUEST_FORM_SETTINGS, pricingSaved: false })
  })
})
