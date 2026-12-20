import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sql as drizzleSql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { EmailMessage } from '../adapters/email'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { user } from '../db/schema'
import { deliveryTracker, emailNotifier } from '../server/notifications'
import { PRINT_TYPE_SETTING } from './printTypes'
import { DEFAULT_REQUEST_FORM_SETTINGS, REQUEST_FORM_SETTING } from './requestForm'
import { STLQuestService } from './services'
import { STAGE_EMAIL_WINDOW_MS, STAGE_EMAILS_SETTING } from './stageEmails'
import { USAGE_TRACKING_SETTING } from './usageTracking'
import type { EventBus, Identity, Notifier, StageEmailDelivery, Telemetry } from './types'

const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
const member: Identity = { id: 'member', email: 'member@example.com', name: 'Member', role: 'requester' }
const customer = { name: 'Casey Customer', email: 'casey@example.com' }
const link = { name: 'Bracket', quantity: 5, sourceUrl: 'https://example.com/models/bracket', requestedPrintType: 'filament' } as const

describe('request stage emails', () => {
  let root: string
  let data: string
  let repository: DrizzleRepository
  let assets: LocalAssetStore
  let staging: UploadStaging
  let events: EventBus
  let telemetry: Telemetry & { capture: Mock<Telemetry['capture']> }
  let sent: Mock<(email: StageEmailDelivery) => Promise<void>>
  let canEmail: boolean

  const serviceWith = (notifier: Notifier) =>
    new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined }, async () => undefined, notifier)

  let service: STLQuestService

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-stage-emails-'))
    data = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-stage-emails-data-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    const now = new Date()
    for (const identity of [admin, member]) {
      await repository.database
        .insert(user)
        .values({ id: identity.id, name: identity.name, email: identity.email, emailVerified: true, createdAt: now, updatedAt: now })
        .run()
    }
    await repository.addWorkspaceMember(admin.id, 'owner')
    await repository.addWorkspaceMember(member.id, 'member')
    assets = new LocalAssetStore(root)
    staging = new UploadStaging(data)
    await Promise.all([assets.initialize(), staging.initialize()])
    events = { publish: vi.fn() }
    telemetry = { capture: vi.fn<Telemetry['capture']>(), exception: async () => undefined }
    sent = vi.fn(async () => undefined)
    canEmail = true
    service = serviceWith({
      canSend: async () => false,
      printsReady: async () => undefined,
      canEmail: async () => canEmail,
      stageEmail: sent,
    })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await repository.close()
    await Promise.all([fs.promises.rm(root, { recursive: true }), fs.promises.rm(data, { recursive: true })])
  })

  const enable = async (stages: Record<string, boolean>) => await repository.setSetting(STAGE_EMAILS_SETTING, stages)
  const forContact = async () => await service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, admin)
  const forMember = async () => await service.createLinkedRequest({ ...link, requester: { kind: 'member', userId: member.id } }, admin)
  const stages = () => sent.mock.calls.map(([email]) => email.stage)

  it('emails the received email to a contact with a tracking link that opens the request', async () => {
    const emails: EmailMessage[] = []
    const deliveries = deliveryTracker()
    service = serviceWith(
      emailNotifier({
        mailer: async () => ({
          delivery: { send: async (message) => void emails.push(message), verify: async () => undefined },
          relayed: false,
          ownServer: false,
        }),
        telemetry,
        workspaceId: 'workspace',
        workspaceName: async () => 'Print lab',
        branding: async () => ({}),
        appUrl: () => 'https://print.example',
        deliveries,
        recipientLocale: async () => undefined,
        unsubscribeToken: () => 'signed',
      }),
    )

    const id = await forContact()
    expect(await deliveries.drain(5_000)).toBe(true)

    expect(emails.map(({ to }) => to)).toEqual([customer.email])
    const trackingUrl = emails[0]!.text.match(/https:\/\/print\.example\/track\/([\w-]+)/)
    expect(trackingUrl).not.toBeNull()
    expect((await repository.requestForTrackingToken(trackingUrl![1]!))?.requestId).toBe(id)
    expect(telemetry.capture).toHaveBeenCalledWith(admin.id, 'stage_email_sent', { stage: 'received' })
  })

  it('emails the received email to the member a request is for', async () => {
    await forMember()
    expect(sent).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'received',
        recipient: { kind: 'member', userId: member.id, email: member.email, name: member.name },
      }),
    )
  })

  it('sends one printing email however many copies move within ten minutes', async () => {
    await enable({ printing: true })
    const id = await forContact()
    sent.mockClear()

    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)
    for (let moved = 0; moved < 4; moved += 1) await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)

    expect(sent).toHaveBeenCalledTimes(1)
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ stage: 'printing', count: 1, request: expect.objectContaining({ id }) }))
  })

  it('sends the stage again once ten minutes have passed', async () => {
    await enable({ printing: true })
    const id = await forContact()
    vi.useFakeTimers({ toFake: ['Date'] })
    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)
    vi.setSystemTime(Date.now() + STAGE_EMAIL_WINDOW_MS + 1)
    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)

    expect(stages()).toEqual(['received', 'printing', 'printing'])
  })

  it('emails the printing email when an admin starts a plate with the request’s copies', async () => {
    await enable({ printing: true })
    await repository.setSetting(USAGE_TRACKING_SETTING, true)
    await repository.changeInventory('printers', (current) => [...current, { id: 'fdm', name: 'X1C', printType: 'filament' }])
    const id = await forContact()
    sent.mockClear()

    await service.createPlate({ printerId: 'fdm', otherStuff: false, items: [{ requestId: id, status: 'todo', copies: 2 }] }, admin)

    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ stage: 'printing', count: 2, request: expect.objectContaining({ id }) }))
  })

  it('counts every copy then in Ready, so a batch the window held back shows in the next ready email', async () => {
    const id = await forContact()
    vi.useFakeTimers({ toFake: ['Date'] })
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 2 }, admin)
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)
    vi.setSystemTime(Date.now() + STAGE_EMAIL_WINDOW_MS + 1)
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)

    const ready = sent.mock.calls.map(([email]) => email).filter(({ stage }) => stage === 'ready')
    expect(ready.map(({ count, request }) => [count, request.quantity])).toEqual([
      [2, 5],
      [4, 5],
    ])
  })

  it('emails the archived email when the workspace archives the request automatically', async () => {
    await enable({ archived: true })
    await repository.setSetting('board', { privateRequests: false, autoArchiveDays: 7 })
    const id = await forContact()
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 5 }, admin)
    sent.mockClear()

    await service.autoArchiveReadyRequests((await repository.getRequest(id))!.completedAt! + 7 * 24 * 60 * 60_000)

    expect(sent).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'archived', actorId: undefined, request: expect.objectContaining({ id }) }),
    )
  })

  it('reads a saved request back only when its stage emails', async () => {
    await enable({ received: false })
    const getRequest = vi.spyOn(repository, 'getRequest')

    await forContact()

    expect(getRequest).not.toHaveBeenCalled()
  })

  it('keeps the new request when reading it back for the received email fails', async () => {
    const getRequest = vi.spyOn(repository, 'getRequest').mockRejectedValue(new Error('database busy'))

    const id = await forContact()

    getRequest.mockRestore()
    expect(await repository.getRequest(id)).toBeDefined()
    expect(telemetry.capture).toHaveBeenCalledWith(admin.id, 'request_created', expect.anything())
  })

  it('sends one email per request in a batch move', async () => {
    await enable({ printing: true })
    const first = await forContact()
    const second = await forMember()
    sent.mockClear()

    await service.moveCopiesBatch(
      [
        { id: first, from: 'todo', to: 'in_progress', count: 3 },
        { id: second, from: 'todo', to: 'in_progress', count: 1 },
      ],
      admin,
    )

    expect(sent.mock.calls.map(([email]) => [email.request.id, email.count])).toEqual([
      [first, 3],
      [second, 1],
    ])
  })

  it('sends nothing for a stage the workspace has turned off', async () => {
    const id = await forContact()
    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)
    expect(stages()).toEqual(['received'])
  })

  it('sends nothing to a member who turned the emails off', async () => {
    await service.setNotificationPreference('print-ready', false, member)
    const id = await forMember()
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)
    expect(sent).not.toHaveBeenCalled()
  })

  it('sends nothing to a contact who unsubscribed from the request', async () => {
    const id = await forContact()
    expect(await service.unsubscribeContact(id, (email) => email === customer.email)).toBe(true)
    sent.mockClear()

    await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)

    expect(sent).not.toHaveBeenCalled()
  })

  describe('public-form requests', () => {
    let emails: EmailMessage[]
    let deliveries: ReturnType<typeof deliveryTracker>

    beforeEach(async () => {
      emails = []
      deliveries = deliveryTracker()
      service = serviceWith(
        emailNotifier({
          mailer: async () => ({
            delivery: { send: async (message) => void emails.push(message), verify: async () => undefined },
            relayed: false,
            ownServer: false,
          }),
          telemetry,
          workspaceId: 'workspace',
          workspaceName: async () => 'Print lab',
          branding: async () => ({}),
          appUrl: () => 'https://print.example',
          deliveries,
          recipientLocale: async () => undefined,
          unsubscribeToken: () => 'signed',
        }),
      )
      await repository.setSetting(PRINT_TYPE_SETTING, 'filament')
      await repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true })
    })

    const submitPublic = async (quantity: number) => {
      const submitted = await service.submitPublicRequest(
        { model: { sourceUrl: link.sourceUrl }, printType: 'filament', quantity, contact: customer },
        'hash',
        async () => undefined,
      )
      return (submitted as { requestId: string }).requestId
    }
    const delivered = async () => {
      expect(await deliveries.drain(5_000)).toBe(true)
      return emails.map(({ to, subject }) => ({ to, subject }))
    }

    it('holds the stage emails until the contact confirms, then sends only the later ones', async () => {
      await enable({ printing: true, archived: true })
      const id = await submitPublic(3)

      await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)
      await service.moveCopies({ id, from: 'in_progress', to: 'done', count: 1 }, admin)
      expect(await delivered()).toEqual([])

      expect(await service.confirmPublicRequest('hash')).toBe(true)
      await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)
      await service.archiveRequests([id], admin)

      expect(await delivered()).toEqual([
        { to: customer.email, subject: 'Print lab received your request for bracket' },
        { to: customer.email, subject: 'Your prints are ready in Print lab' },
        { to: customer.email, subject: 'bracket is closed' },
      ])
    })

    it('holds the archived email while the contact never confirmed', async () => {
      await enable({ archived: true })
      const id = await submitPublic(1)

      await service.archiveRequests([id], admin)

      expect(await delivered()).toEqual([])
    })

    it('emails a stage to a contact who confirms while the move that reaches it is under way', async () => {
      const id = await submitPublic(1)
      const moveCopies = repository.moveCopies.bind(repository)
      // The confirmation lands after the move read the request and before it notifies.
      vi.spyOn(repository, 'moveCopies').mockImplementation(async (input) => {
        await moveCopies(input)
        expect(await repository.confirmPublicRequest('hash', Date.now())).toBeDefined()
      })

      await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)

      expect(await delivered()).toEqual([{ to: customer.email, subject: 'Your print is ready in Print lab' }])
    })

    it('sends the stage emails to an address an admin corrected, and the old confirmation link stops working', async () => {
      const id = await submitPublic(1)

      await service.setRequestContact(id, { name: customer.name, email: 'casey.fixed@example.com' }, admin)
      await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)

      expect(await delivered()).toEqual([{ to: 'casey.fixed@example.com', subject: 'Your print is ready in Print lab' }])
      expect(await service.confirmPublicRequest('hash')).toBe(false)
    })
  })

  it('sends nothing to a member about a change they made themselves', async () => {
    await service.createLinkedRequest(link, { ...member, role: 'requester' })
    expect(sent).not.toHaveBeenCalled()
  })

  it('emails the archived email when an admin archives the request', async () => {
    await enable({ archived: true })
    const id = await forContact()
    sent.mockClear()

    await service.archiveRequests([id], admin)

    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ stage: 'archived', actorId: admin.id }))
  })

  it('claims nothing while the workspace cannot send, so the email still goes once it can', async () => {
    await enable({ printing: true })
    const id = await forContact()
    canEmail = false
    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)
    canEmail = true
    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 1 }, admin)

    expect(stages()).toEqual(['received', 'printing'])
  })

  it('keeps the change when the email cannot be claimed', async () => {
    await repository.database.run(drizzleSql`DROP TABLE request_stage_emails`)
    const id = await forContact()
    expect(await service.getRequest(id)).toBeDefined()
    expect(sent).not.toHaveBeenCalled()
  })

  describe('contact details', () => {
    it('lets an admin correct the contact, and a new address gets emails again', async () => {
      const id = await forContact()
      await service.unsubscribeContact(id, () => true)

      await service.setRequestContact(id, { name: 'Casey', email: 'Casey.New@Example.com' }, admin)

      const stored = await service.getRequest(id)
      expect(stored?.contact).toEqual({ name: 'Casey', email: 'casey.new@example.com' })
      expect(stored?.contactUnsubscribedAt).toBeUndefined()
    })

    it('keeps the unsubscribe when only the name changes', async () => {
      const id = await forContact()
      await service.unsubscribeContact(id, () => true)

      await service.setRequestContact(id, { name: 'Casey C.', email: customer.email }, admin)

      expect((await service.getRequest(id))?.contactUnsubscribedAt).toBeTypeOf('number')
    })

    it('refuses an address that is not one', async () => {
      const id = await forContact()
      await expect(service.setRequestContact(id, { name: 'Casey', email: 'not an address' }, admin)).rejects.toMatchObject({ status: 400 })
    })

    it('refuses a member', async () => {
      const id = await forContact()
      await expect(service.setRequestContact(id, customer, member)).rejects.toMatchObject({ status: 403 })
    })

    it('refuses a request that is for a member', async () => {
      const id = await forMember()
      await expect(service.setRequestContact(id, customer, admin)).rejects.toMatchObject({ status: 409 })
    })

    it('shows admins, and only admins, that the contact unsubscribed', async () => {
      const id = await forContact()
      await service.unsubscribeContact(id, () => true)

      const [asAdmin] = (await service.listRequests(admin)).requests
      expect(asAdmin?.contactUnsubscribedAt).toBeTypeOf('number')
      expect(asAdmin?.id).toBe(id)
      const [asMember] = (await service.listRequests(member)).requests
      expect(asMember?.id).toBe(id)
      expect(asMember?.contactUnsubscribedAt).toBeUndefined()
    })
  })

  describe('unsubscribing', () => {
    it('does nothing for a link sent to an address the request no longer has', async () => {
      const id = await forContact()
      expect(await service.unsubscribeContact(id, (email) => email === 'old@example.com')).toBe(false)
      expect((await service.getRequest(id))?.contactUnsubscribedAt).toBeUndefined()
    })

    it('does nothing for a request that is for a member', async () => {
      const id = await forMember()
      expect(await service.unsubscribeContact(id, () => true)).toBe(false)
    })

    it('does nothing for a request that is gone', async () => {
      expect(await service.unsubscribeContact('missing', () => true)).toBe(false)
    })

    it('keeps the first unsubscribe time when the link is used again', async () => {
      const id = await forContact()
      await service.unsubscribeContact(id, () => true)
      const first = (await service.getRequest(id))?.contactUnsubscribedAt
      expect(await service.unsubscribeContact(id, () => true)).toBe(true)
      expect((await service.getRequest(id))?.contactUnsubscribedAt).toBe(first)
    })
  })
})
