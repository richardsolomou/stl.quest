import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '../adapters/email'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { user } from '../db/schema'
import { deliveryTracker, emailNotifier } from '../server/notifications'
import type { Consumable } from './consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, PRICE_CALCULATOR_SETTING } from './priceCalculator'
import { PRINT_TYPE_SETTING } from './printTypes'
import { DEFAULT_REQUEST_FORM_SETTINGS, REQUEST_FORM_SETTING, type PublicSubmission } from './requestForm'
import { server as serverText } from './i18n/en/server'
import { STLQuestService } from './services'
import type { Identity } from './types'

const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'USD' as const, markupPercent: 80 }
const pla: Consumable = { id: 'pla', kind: 'filament', name: 'PLA · Red', colour: { name: 'Red', hex: '#ff0000' }, pricePerKg: 22 }
const oldPla: Consumable = { id: 'old-pla', kind: 'filament', name: 'PLA · Old', pricePerKg: 18, archived: true }
const resin: Consumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.1 }
const petg: Consumable = { id: 'petg', kind: 'filament', name: 'PETG', pricePerKg: 25 }
const open = { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true }
const uploadId = '6f1c9a52-8b0e-4f4d-9a57-3c1e0d2b7a11'
const measured = { dimensions: { widthMm: 20, depthMm: 20, heightMm: 20 }, volumeMm3: 20 ** 3, surfaceAreaMm2: 6 * 20 ** 2 }
const contact = { name: ' Ada Lovelace ', email: 'Ada@Example.com' }
const model = Buffer.from('solid cube\nendsolid cube\n')

describe('requests sent through the public form', () => {
  let root: string
  let repository: DrizzleRepository
  let assets: LocalAssetStore
  let staging: UploadStaging
  let service: STLQuestService
  const capture = vi.fn()
  const publish = vi.fn()
  const removeUpload = vi.fn(async () => undefined)

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-public-submit-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    assets = new LocalAssetStore(path.join(root, 'assets'))
    staging = new UploadStaging(path.join(root, 'staging'))
    await Promise.all([assets.initialize(), staging.initialize()])
    capture.mockClear()
    publish.mockClear()
    removeUpload.mockClear()
    service = new STLQuestService(
      repository,
      assets,
      staging,
      { publish },
      { capture, exception: async () => undefined },
      { remove: removeUpload },
    )
    await repository.setSetting(PRINT_TYPE_SETTING, 'filament')
    await repository.setSetting(PRICE_CALCULATOR_SETTING, rates)
    await repository.changeInventory('consumables', () => [pla, oldPla, resin])
    await repository.setSetting(REQUEST_FORM_SETTING, open)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await repository.close()
    await fs.promises.rm(root, { recursive: true })
  })

  /** A visitor's model, uploaded and measured, waiting for a request to take it. */
  async function measuredUpload(id = uploadId) {
    await service.startGuestUpload({ id, fileName: 'Bracket v2.stl', bytes: model.length, client: 'visitor' }, 0)
    await service.measureGuestUpload(id, measured, 1)
  }

  /** Copies the upload's file to where staging finishes uploads from, as local staging does. */
  const stage = vi.fn(async (id: string) => {
    const partPath = staging.uploadPart(id)
    await fs.promises.writeFile(partPath, model)
    return { partPath, copy: true }
  })

  const uploaded = (overrides: Partial<PublicSubmission> = {}): PublicSubmission => ({
    model: { uploadId },
    printType: 'filament',
    materialId: 'pla',
    quantity: 2,
    notes: ' Matte finish, please. ',
    contact,
    ...overrides,
  })

  const linked = (overrides: Partial<PublicSubmission> = {}): PublicSubmission => ({
    model: { sourceUrl: 'https://models.example/things/wall%20hook' },
    printType: 'filament',
    quantity: 1,
    contact,
    ...overrides,
  })

  /** The upload parts left in staging, apart from the tus uploads' own folder. */
  const stagedParts = async () => (await fs.promises.readdir(path.join(root, 'staging'))).filter((name) => name.endsWith('.part'))
  const stored = async (filePath: string) => Buffer.from(await new Response((await assets.read(filePath)).stream).arrayBuffer())

  async function nothingStored() {
    expect(await repository.listRequests()).toEqual([])
    expect(await repository.listOperations()).toEqual([])
    expect(await stagedParts()).toEqual([])
  }

  describe('the material check', () => {
    beforeEach(() => {
      stage.mockClear()
    })

    it("refuses an archived material, one of another print type, and another workspace's, storing nothing", async () => {
      const now = new Date()
      await repository.database
        .insert(user)
        .values({ id: 'owner', name: 'Owner', email: 'owner@example.com', emailVerified: true, createdAt: now, updatedAt: now })
        .run()
      const other = await repository.scoped((await repository.createWorkspace({ id: 'owner' }, 'Second farm')).id)
      await other.changeInventory('consumables', () => [petg])
      await measuredUpload()

      for (const materialId of ['old-pla', 'grey', 'petg']) {
        const refused = await service.submitPublicRequest(uploaded({ materialId }), 'hash', stage, 2).catch((error: Response) => error)
        expect(refused).toMatchObject({ status: 400 })
        expect(await (refused as Response).text()).toBe(serverText.requestForm.materialNotOffered)
        await expect(service.submitPublicRequest(linked({ materialId }), 'hash', stage, 2)).rejects.toMatchObject({ status: 400 })
      }

      expect(stage).not.toHaveBeenCalled()
      await nothingStored()
      // The visitor can still choose an offered material and send the same model.
      expect(await repository.guestUpload(uploadId, 2)).toMatchObject({ measurement: measured })
      expect(capture).not.toHaveBeenCalledWith('server', 'public_request_submitted', expect.anything())
    })

    it('takes a material the form offers, or none', async () => {
      const chosen = await service.submitPublicRequest(linked({ materialId: 'pla' }), 'hash-1', stage, 2)
      const none = await service.submitPublicRequest(linked({ contact: { name: 'Grace', email: 'grace@example.com' } }), 'hash-2', stage, 2)

      expect(await repository.getRequest((chosen as { requestId: string }).requestId)).toMatchObject({ materialId: 'pla' })
      expect((await repository.getRequest((none as { requestId: string }).requestId))?.materialId).toBeUndefined()
    })
  })

  it('stores a linked model as a request with its contact and choices, and no estimate', async () => {
    const result = await service.submitPublicRequest(linked({ notes: '  Hook for a towel.  ' }), 'hash', stage, 2)

    expect(result).toEqual({ status: 'submitted', requestId: expect.any(String) })
    expect(await repository.getRequest((result as { requestId: string }).requestId)).toMatchObject({
      name: 'wall hook',
      sourceUrl: 'https://models.example/things/wall%20hook',
      quantity: 1,
      notes: 'Hook for a towel.',
      requestedPrintType: 'filament',
      ownerUserId: null,
      contact: { name: 'Ada Lovelace', email: 'ada@example.com' },
      intake: 'public_form',
      contactConfirmed: false,
    })
    expect((await repository.getRequest((result as { requestId: string }).requestId))?.quote).toBeUndefined()
    expect(stage).not.toHaveBeenCalled()
    expect(publish).toHaveBeenCalledWith('request.created')
    expect(capture).toHaveBeenCalledWith('server', 'public_request_submitted', {
      has_upload: false,
      print_type: 'filament',
      quote_shown: false,
    })
  })

  it('emails the contact the received email with a tracking link that opens it once they confirm their address', async () => {
    const emails: EmailMessage[] = []
    const deliveries = deliveryTracker()
    const notified = new STLQuestService(
      repository,
      assets,
      staging,
      { publish },
      { capture, exception: async () => undefined },
      { remove: removeUpload },
      async () => undefined,
      emailNotifier({
        mailer: async () => ({
          delivery: { send: async (message) => void emails.push(message), verify: async () => undefined },
          relayed: false,
          ownServer: false,
        }),
        telemetry: { capture, exception: async () => undefined },
        workspaceId: 'workspace',
        workspaceName: async () => 'Print lab',
        branding: async () => ({}),
        appUrl: () => 'https://print.example',
        deliveries,
        recipientLocale: async () => undefined,
        unsubscribeToken: () => 'signed',
      }),
    )

    const result = await notified.submitPublicRequest(linked(), 'hash', stage, 2)
    expect(await deliveries.drain(5_000)).toBe(true)
    // Nothing goes to an address nobody confirmed beyond the confirmation email the form sends itself.
    expect(emails).toEqual([])

    expect(await notified.confirmPublicRequest('hash')).toBe(true)
    expect(await notified.confirmPublicRequest('hash')).toBe(false)
    expect(await deliveries.drain(5_000)).toBe(true)

    expect(emails.map(({ to, subject }) => ({ to, subject }))).toEqual([
      { to: 'ada@example.com', subject: 'Print lab received your request for wall hook' },
    ])
    const tracking = /https:\/\/print\.example\/track\/([\w-]+)/.exec(emails[0]!.text)
    expect((await repository.requestForTrackingToken(tracking![1]!))?.requestId).toBe((result as { requestId: string }).requestId)
  })

  it('shows whether the contact confirmed their address to admins only', async () => {
    await service.submitPublicRequest(linked(), 'hash', stage, 2)
    const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
    const requester: Identity = { id: 'requester', email: 'someone@example.com', name: 'Someone', role: 'requester' }

    expect((await service.listRequests(admin)).requests[0]).toMatchObject({ contactConfirmed: false })
    expect((await service.listRequests(requester)).requests[0]).not.toHaveProperty('contactConfirmed')
  })

  it('moves a measured upload into a new request with the estimate the form showed', async () => {
    await measuredUpload()
    const shown = await service.quotePublicRequest({ uploadId, printType: 'filament', materialId: 'pla', quantity: 2 }, 2)

    const result = await service.submitPublicRequest(uploaded(), 'hash', stage, 3)

    expect(result).toEqual({ status: 'submitted', requestId: expect.any(String) })
    const request = await repository.getRequest((result as { requestId: string }).requestId)
    expect(request).toMatchObject({
      name: 'Bracket v2',
      fileName: 'Bracket v2.stl',
      quantity: 2,
      notes: 'Matte finish, please.',
      materialId: 'pla',
      intake: 'public_form',
      quote: { ...(shown as { quote: object }).quote, quantity: 2 },
    })
    expect(await stored(request!.filePath!)).toEqual(model)
    // The upload left the form's uploads and its staged part, and its tus record goes too.
    expect(await repository.guestUpload(uploadId, 3)).toBeUndefined()
    expect(await repository.listOperations()).toEqual([])
    expect(await stagedParts()).toEqual([])
    expect(removeUpload).toHaveBeenCalledWith(uploadId)
    expect(capture).toHaveBeenCalledWith('server', 'public_request_submitted', {
      has_upload: true,
      print_type: 'filament',
      quote_shown: true,
    })
  })

  it('stores no estimate while the form shows no prices', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, showPrices: false })
    await measuredUpload()

    const result = await service.submitPublicRequest(uploaded(), 'hash', stage, 3)

    expect((await repository.getRequest((result as { requestId: string }).requestId))?.quote).toBeUndefined()
    expect(capture).toHaveBeenCalledWith('server', 'public_request_submitted', expect.objectContaining({ quote_shown: false }))
  })

  it('answers expired for an upload that is gone or was never measured', async () => {
    await service.startGuestUpload({ id: uploadId, fileName: 'cube.stl', bytes: 10, client: 'visitor' }, 0)

    expect(await service.submitPublicRequest(uploaded(), 'hash', stage, 2)).toEqual({ status: 'expired' })
    expect(await service.submitPublicRequest(uploaded({ model: { uploadId: crypto.randomUUID() } }), 'hash', stage, 2)).toEqual({
      status: 'expired',
    })
    await nothingStored()
  })

  it('refuses a second open request from an address that has not confirmed, without copying its model', async () => {
    await service.submitPublicRequest(linked(), 'first', stage, 2)
    await measuredUpload()
    stage.mockClear()

    expect(await service.submitPublicRequest(uploaded(), 'second', stage, 3)).toEqual({ status: 'unconfirmed' })
    expect(stage).not.toHaveBeenCalled()
    expect(await repository.listRequests()).toHaveLength(1)
  })

  /** Stages like `stage`, after another submission took the day's last place between the first look and the locked check. */
  const stageAfterAnother = (staged: (id: string) => Promise<{ partPath: string; copy: boolean }>) => async (id: string) => {
    await service.submitPublicRequest(linked({ contact: { name: 'Grace', email: 'grace@example.com' } }), 'other', stage, 2)
    return await staged(id)
  }

  it('leaves no copied part behind when the limits refuse a submission after its model was staged', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, dailySubmissionLimit: 1 })
    await measuredUpload()

    expect(await service.submitPublicRequest(uploaded(), 'hash', stageAfterAnother(stage), 3)).toEqual({ status: 'dailyLimit' })
    expect(await stagedParts()).toEqual([])
    expect(await repository.listOperations()).toEqual([])
  })

  it("keeps a staged part that is the visitor's upload itself when the limits refuse the submission", async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, dailySubmissionLimit: 1 })
    await measuredUpload()
    const upload = path.join(root, 'staging', 'visitor-upload.part')
    await fs.promises.writeFile(upload, model)
    const stageUploadItself = async () => ({ partPath: upload, copy: false })

    expect(await service.submitPublicRequest(uploaded(), 'hash', stageAfterAnother(stageUploadItself), 3)).toEqual({
      status: 'dailyLimit',
    })
    expect(await fs.promises.readFile(upload)).toEqual(model)
  })

  it('refuses a contact, quantity, or link the form would not take', async () => {
    for (const submission of [
      linked({ contact: { name: ' ', email: 'ada@example.com' } }),
      linked({ contact: { name: 'Ada', email: 'not an address' } }),
      linked({ quantity: 0 }),
      linked({ model: { sourceUrl: 'javascript:alert(1)' } }),
      linked({ notes: 'x'.repeat(10_000) }),
    ])
      await expect(service.submitPublicRequest(submission, 'hash', stage, 2)).rejects.toMatchObject({ status: 400 })
    await expect(service.submitPublicRequest(linked({ printType: 'resin' }), 'hash', stage, 2)).rejects.toMatchObject({ status: 400 })
    await nothingStored()
  })

  it('answers as a missing workspace while the form is closed', async () => {
    await repository.setSetting(REQUEST_FORM_SETTING, { ...open, enabled: false })

    await expect(service.submitPublicRequest(linked(), 'hash', stage, 2)).rejects.toMatchObject({ status: 404 })
    await nothingStored()
  })

  it('confirms an address once, telling open boards and recording it', async () => {
    await service.submitPublicRequest(linked(), 'hash', stage, 2)
    publish.mockClear()

    expect(await service.confirmPublicRequest('hash')).toBe(true)
    expect(await service.confirmPublicRequest('hash')).toBe(false)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith('request.updated')
    expect(capture).toHaveBeenCalledWith('server', 'public_request_confirmed', {})
  })

  describe('recovery', () => {
    it('finishes a submission that stopped before its model was copied', async () => {
      await measuredUpload()
      vi.spyOn(staging, 'publishUpload').mockRejectedValueOnce(new Error('process stopped'))
      await expect(service.submitPublicRequest(uploaded(), 'hash', stage, 3)).rejects.toThrow('process stopped')
      expect(await repository.listRequests()).toEqual([])

      await service.recoverOperations()

      const [request] = await repository.listRequests()
      expect(request).toMatchObject({ name: 'Bracket v2', intake: 'public_form', contact: { email: 'ada@example.com' } })
      expect(await stored(request.filePath!)).toEqual(model)
      expect(await repository.listOperations()).toEqual([])
      expect(removeUpload).toHaveBeenCalledWith(uploadId)
      // The visitor saw an error and got no email, so the request waits on no link and the address can send again.
      expect(await repository.requestForConfirmationToken('hash')).toBeUndefined()
      expect(await service.submitPublicRequest(linked(), 'next', stage, 4)).toMatchObject({ status: 'submitted' })
    })

    it('finishes a submission that stopped after its model was copied', async () => {
      await measuredUpload()
      vi.spyOn(repository, 'completeGuestUploadOperation').mockRejectedValueOnce(new Error('process stopped'))
      await expect(service.submitPublicRequest(uploaded(), 'hash', stage, 3)).rejects.toThrow('process stopped')
      expect(await repository.listOperations()).toMatchObject([{ state: 'assets_moved' }])

      await service.recoverOperations()

      expect(await repository.listRequests()).toMatchObject([{ name: 'Bracket v2', intake: 'public_form' }])
      expect(await repository.listOperations()).toEqual([])
    })

    it('drops a submission whose model is gone, storing no request', async () => {
      await measuredUpload()

      const missingPart = async (id: string) => ({ partPath: staging.uploadPart(id), copy: true })
      await expect(service.submitPublicRequest(uploaded(), 'hash', missingPart, 3)).rejects.toMatchObject({
        status: 410,
      })
      await nothingStored()
    })

    it('drops a submission the storage has no room for, with nothing left behind', async () => {
      await measuredUpload()
      vi.spyOn(assets, 'writeStream').mockRejectedValueOnce(Object.assign(new Error('quota'), { status: 413 }))

      const refused = await service.submitPublicRequest(uploaded(), 'hash', stage, 3).catch((error: Response) => error)

      expect(refused).toMatchObject({ status: 413 })
      expect(await (refused as Response).text()).toBe(serverText.requestForm.storageFull)
      await nothingStored()
    })

    it('drops a stopped submission the storage has no room for and carries on recovering the rest', async () => {
      await measuredUpload()
      vi.spyOn(staging, 'publishUpload').mockRejectedValueOnce(new Error('process stopped'))
      await expect(service.submitPublicRequest(uploaded(), 'hash', stage, 3)).rejects.toThrow('process stopped')
      vi.spyOn(assets, 'writeStream').mockRejectedValueOnce(Object.assign(new Error('quota'), { status: 413 }))

      await expect(service.recoverOperations()).resolves.toBeUndefined()
      await nothingStored()
    })
  })
})
