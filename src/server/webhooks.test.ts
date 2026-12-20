import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { STLQuestService } from '../core/services'
import type { Identity, Telemetry } from '../core/types'
import {
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_DELIVERY_RETENTION_MS,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  WEBHOOK_SWITCH_OFF_AFTER_MS,
  type WebhookEventType,
} from '../core/webhooks'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { member, organization, user, webhookDeliveries, webhookOutbox } from '../db/schema'
import type { EmailDelivery } from '../adapters/email'
import {
  deliverDueWebhooks,
  emailWebhookSwitchedOff,
  pruneWebhookDeliveries,
  WebhookEndpointError,
  webhookEndpointFormInput,
  webhookEndpointInput,
  webhookEndpointUrl,
} from './webhooks'
import { withRequestLocale } from './locale'
import { webhookSender } from './webhookSender'

const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
const requester: Identity = { id: 'requester', email: 'owner@example.com', name: 'Owner', role: 'requester' }
const captureService = vi.fn()
const telemetry: Telemetry = { capture: captureService, exception: vi.fn() }
const captureDelivery = vi.fn()
const deliveryTelemetry: Telemetry = { capture: captureDelivery, exception: vi.fn() }
const START = Date.UTC(2026, 11, 1, 12)

type Received = { headers: http.IncomingHttpHeaders; body: string; at: number }

/** A local endpoint that records each delivery and answers with `status`. */
async function receiver() {
  const received: Received[] = []
  const state = { status: 204 }
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      received.push({ headers: request.headers, body: Buffer.concat(chunks).toString('utf8'), at: Date.now() })
      response.writeHead(state.status).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}/hooks`, received, state, close: () => new Promise((resolve) => server.close(resolve)) }
}

/** Stores a checked endpoint straight through a repository, as the service does once it has checked the caller. */
async function addEndpoint(repository: DrizzleRepository, input: { url: string; events: unknown }, options = { publicOnly: false }) {
  const prepared = webhookEndpointInput(input, options)
  if (!(await repository.createWebhookEndpoint(prepared.endpoint, Date.now()))) throw new Error('endpoint limit reached')
  const endpoint = (await repository.listWebhookEndpoints()).find(({ id }) => id === prepared.endpoint.id)!
  return { endpoint, secret: prepared.secret }
}

/** The documented check: HMAC-SHA256 of `<t>.<raw body>` keyed by the secret, compared in constant time. */
function verifySignature(secret: string, header: string, body: string) {
  const parts = Object.fromEntries(header.split(',').map((part) => part.split('=') as [string, string]))
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${body}`).digest()
  const given = Buffer.from(parts.v1, 'hex')
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}

describe('outbound webhooks', () => {
  let directory: string
  let file: string
  let repository: DrizzleRepository
  let service: STLQuestService
  let endpoint: Awaited<ReturnType<typeof receiver>>
  const send = webhookSender({ guarded: false })

  async function open() {
    repository = await DrizzleRepository.create(createDatabase(file))
    const assets = new LocalAssetStore(path.join(directory, 'assets'))
    const staging = new UploadStaging(path.join(directory, 'staging'))
    await Promise.all([assets.initialize(), staging.initialize()])
    service = new STLQuestService(repository, assets, staging, { publish: vi.fn() }, telemetry, { remove: async () => undefined })
  }

  async function subscribe(events: WebhookEventType[], url = endpoint.url) {
    return await addEndpoint(repository, { url, events })
  }

  async function linkedRequest(quantity = 2) {
    return await service.createLinkedRequest({ name: 'Bracket', quantity, sourceUrl: 'https://models.example.com/bracket' }, requester)
  }

  const deliver = (options: Partial<Parameters<typeof deliverDueWebhooks>[1]> = {}) =>
    deliverDueWebhooks(repository, { send, telemetry: deliveryTelemetry, ...options })

  beforeEach(async () => {
    vi.stubEnv('INTEGRATIONS_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64url'))
    captureDelivery.mockClear()
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-webhooks-'))
    file = path.join(directory, 'stlquest.sqlite')
    await open()
    const now = new Date()
    for (const identity of [admin, requester])
      await repository.database
        .insert(user)
        .values({
          id: identity.id,
          name: identity.name,
          email: identity.email,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
          role: 'requester',
        })
        .run()
    endpoint = await receiver()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await endpoint.close()
    await repository.close()
    await fs.promises.rm(directory, { recursive: true, force: true })
  })

  it('posts one signed copies.ready delivery when copies move to Ready', async () => {
    const { secret } = await subscribe(['copies.ready'])
    const id = await linkedRequest()

    await service.moveCopies({ id, from: 'todo', to: 'done', count: 2 }, admin)
    expect(await deliver()).toBe(1)
    expect(await deliver()).toBe(0)

    expect(endpoint.received).toHaveLength(1)
    const [delivery] = endpoint.received
    expect(delivery.headers['content-type']).toBe('application/json')
    expect(verifySignature(secret, String(delivery.headers['stlquest-signature']), delivery.body)).toBe(true)
    expect(verifySignature('whsec_wrong', String(delivery.headers['stlquest-signature']), delivery.body)).toBe(false)
    const body = JSON.parse(delivery.body)
    expect(body).toMatchObject({
      type: 'copies.ready',
      data: { count: 2, from: { id: 'todo', name: 'Queue' }, request: { id, name: 'Bracket', stages: { todo: 0, done: 2 } } },
    })
    expect(delivery.headers['stlquest-event-id']).toBe(body.id)
    expect(new Date(body.created_at).toISOString()).toBe(body.created_at)
    expect(captureDelivery).toHaveBeenCalledWith('server', 'webhook_delivery_completed', {
      status_class: '2xx',
      workspace_id: 'test-workspace',
    })
  })

  it('records each change an endpoint asks for, and nothing without one', async () => {
    const id = await linkedRequest()
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 1 }, admin)
    expect(await repository.database.select().from(webhookOutbox).all()).toEqual([])

    await subscribe(['request.created', 'request.updated', 'request.archived', 'request.deleted', 'copies.moved', 'copies.ready'])
    const second = await linkedRequest(3)
    await service.update(second, { name: 'Bracket v2' }, admin)
    await service.moveCopies({ id: second, from: 'todo', to: 'in_progress', count: 1 }, admin)
    await service.archiveRequests([second], admin)
    await service.remove(second, admin)

    const types = (await repository.database.select().from(webhookOutbox).all()).map((event) => [
      event.type,
      JSON.parse(event.payloadJson).request,
    ])
    expect(types.map(([type]) => type)).toEqual([
      'request.created',
      'request.updated',
      'copies.moved',
      'request.archived',
      'request.deleted',
    ])
    expect(types[1][1]).toMatchObject({ name: 'Bracket v2' })
    expect(types[4][1]).toEqual({ id: second, number: 2, tag: 'SQ-2', name: 'Bracket v2' })
  })

  it('records the changes made outside a person’s edit: a direct delete, automatic archiving, removed copies, and an attached model', async () => {
    await subscribe(['request.updated', 'request.archived', 'request.deleted'])
    const deleted = await linkedRequest()
    await repository.deleteRequest(deleted)
    await repository.setSetting('board', { privateRequests: false, autoArchiveDays: 7 })
    const ready = await linkedRequest(1)
    await service.moveCopies({ id: ready, from: 'todo', to: 'done', count: 1 }, admin)
    await service.autoArchiveReadyRequests((await repository.getRequest(ready))!.completedAt! + 7 * 24 * 3_600_000)
    const trimmed = await linkedRequest(3)
    await service.removeCopiesBatch([{ id: trimmed, status: 'todo', count: 1 }], admin)
    const attached = await linkedRequest(1)
    const part = new UploadStaging(path.join(directory, 'staging')).uploadPart('webhook-upload')
    await fs.promises.writeFile(part, 'stl')
    await repository.createUploadSession('webhook-upload', requester.id, Date.now() + 60_000, 3)
    await service.attachModel('webhook-upload', part, attached, 'bracket.stl', requester)

    const events = (await repository.database.select().from(webhookOutbox).all()).map((event) => [
      event.type,
      JSON.parse(event.payloadJson).request.id,
    ])
    expect(events).toEqual([
      ['request.deleted', deleted],
      ['request.archived', ready],
      ['request.updated', trimmed],
      ['request.updated', attached],
    ])
  })

  it('leaves requests on another printer where they are when a printer is deleted', async () => {
    for (const printer of ['saturn', 'mars'])
      await service.createInventoryItem('printers', { id: printer, name: printer, printType: 'resin' }, admin)
    await subscribe(['request.updated'])
    const onSaturn = await linkedRequest(1)
    const onMars = await linkedRequest(1)
    await service.update(onSaturn, { printerId: 'saturn' }, admin)
    await service.update(onMars, { printerId: 'mars' }, admin)

    await service.setInventoryItemArchived('printers', 'saturn', true, admin)
    await service.deleteInventoryItem('printers', 'saturn', admin)

    expect((await repository.getRequest(onSaturn))?.printerId).toBeUndefined()
    expect((await repository.getRequest(onMars))?.printerId).toBe('mars')
    const events = (await repository.database.select().from(webhookOutbox).all()).map((event) => JSON.parse(event.payloadJson).request)
    expect(events.at(-1)).toMatchObject({ id: onSaturn, printer_id: null })
  })

  it('writes events in the transaction of their change, so a change that fails records none', async () => {
    await subscribe(['copies.moved'])
    const id = await linkedRequest(2)
    await expect(
      repository.moveCopiesBatch([
        { id, from: 'todo', to: 'up_next', count: 1 },
        { id, from: 'in_progress', to: 'done', count: 1 },
      ]),
    ).rejects.toThrow()
    expect(await repository.database.select().from(webhookOutbox).all()).toEqual([])
    expect(await repository.database.select().from(webhookDeliveries).all()).toEqual([])
  })

  it('sends only to endpoints of the workspace the change happened in', async () => {
    // The unscoped test repository takes the first workspace, so the test workspace must exist before the other one.
    await repository.listWebhookEndpoints()
    await repository.database
      .insert(organization)
      .values({ id: 'other-workspace', name: 'Other', slug: 'other', createdAt: new Date() })
      .run()
    const other = await repository.scoped('other-workspace')
    await addEndpoint(other, { url: endpoint.url, events: ['request.created'] })
    await linkedRequest()
    expect(await deliver()).toBe(0)
    expect(endpoint.received).toEqual([])
  })

  it('reports the printer a change leaves requests on: starting a plate, and deleting the printer they were on', async () => {
    await service.createInventoryItem('printers', { id: 'saturn', name: 'Saturn', printType: 'resin' }, admin)
    await subscribe(['request.updated', 'copies.moved'])
    const id = await linkedRequest(2)
    await repository.createPlate(
      {
        id: 'plate-1',
        printerId: 'saturn',
        otherStuff: false,
        items: [{ requestId: id, copies: 2 }],
        stage: 'in_progress',
        createdAt: Date.now(),
      },
      [{ id, from: 'todo', to: 'in_progress', count: 2 }],
    )
    await repository.movePlate('plate-1', [{ id, from: 'in_progress', to: 'post_processing', count: 2 }], 'post_processing', Date.now())
    await service.setInventoryItemArchived('printers', 'saturn', true, admin)
    await service.deleteInventoryItem('printers', 'saturn', admin)

    const events = (await repository.database.select().from(webhookOutbox).all()).map((event) => [
      event.type,
      JSON.parse(event.payloadJson).request.printer_id,
    ])
    expect(events).toEqual([
      ['copies.moved', null],
      ['request.updated', 'saturn'],
      ['copies.moved', 'saturn'],
      ['request.updated', null],
    ])
  })

  it('finishes a plate that leaves Printing forward and fails one sent back to print again', async () => {
    await subscribe(['plate.finished', 'plate.failed'])
    const id = await linkedRequest(4)
    const plate = async (plateId: string) => {
      await repository.createPlate(
        { id: plateId, otherStuff: false, items: [{ requestId: id, copies: 2 }], stage: 'in_progress', createdAt: Date.now() },
        [{ id, from: 'todo', to: 'in_progress', count: 2 }],
      )
    }
    await plate('plate-1')
    await repository.movePlate('plate-1', [{ id, from: 'in_progress', to: 'post_processing', count: 2 }], 'post_processing', Date.now())
    await plate('plate-2')
    await repository.movePlate('plate-2', [{ id, from: 'in_progress', to: 'up_next', count: 2 }], undefined, Date.now())

    const events = (await repository.database.select().from(webhookOutbox).all()).map((event) => ({
      type: event.type,
      ...JSON.parse(event.payloadJson),
    }))
    expect(events).toEqual([
      {
        type: 'plate.finished',
        plate: { id: 'plate-1', number: 1, printer_id: null },
        from: { id: 'in_progress', name: 'Printing' },
        to: { id: 'post_processing', name: 'Finishing' },
        copies: [{ request_id: id, count: 2 }],
      },
      {
        type: 'plate.failed',
        plate: { id: 'plate-2', number: 2, printer_id: null },
        from: { id: 'in_progress', name: 'Printing' },
        to: { id: 'up_next', name: 'Up next' },
        copies: [{ request_id: id, count: 2 }],
      },
    ])
  })

  it('retries a failing receiver on the schedule, then switches the endpoint off after three days of failures', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    endpoint.state.status = 500
    const switchedOff = vi.fn()
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()

    let at = START
    expect(await deliver({ onSwitchedOff: switchedOff })).toBe(1)
    for (const delay of WEBHOOK_RETRY_DELAYS_MS) {
      vi.setSystemTime(at + delay - 1)
      expect(await deliver({ onSwitchedOff: switchedOff })).toBe(0)
      at += delay
      vi.setSystemTime(at)
      expect(await deliver({ onSwitchedOff: switchedOff })).toBe(1)
    }
    vi.setSystemTime(at + 7 * 24 * 3_600_000)
    expect(await deliver({ onSwitchedOff: switchedOff })).toBe(0)

    const schedule = [0]
    for (const delay of WEBHOOK_RETRY_DELAYS_MS) schedule.push(schedule.at(-1)! + delay)
    expect(endpoint.received.map((delivery) => delivery.at - START)).toEqual(schedule)
    expect(new Set(endpoint.received.map((delivery) => JSON.parse(delivery.body).id)).size).toBe(1)
    const [failed] = await repository.database.select().from(webhookDeliveries).all()
    expect(failed).toMatchObject({ status: 'failed', attempts: 8, responseStatus: 500, nextAttemptAt: null })
    expect(captureDelivery).toHaveBeenCalledTimes(1)
    expect(captureDelivery).toHaveBeenCalledWith('server', 'webhook_delivery_completed', {
      status_class: '5xx',
      workspace_id: 'test-workspace',
    })

    vi.setSystemTime(START + WEBHOOK_SWITCH_OFF_AFTER_MS - 60_000)
    await linkedRequest()
    expect(await deliver({ onSwitchedOff: switchedOff })).toBe(1)
    expect(switchedOff).not.toHaveBeenCalled()
    expect((await repository.listWebhookEndpoints())[0]).toMatchObject({ enabled: true, failingSince: START })

    // The day-three event fails, and so does the retry of the one before, due now too; only one of them switches it off.
    vi.setSystemTime(START + WEBHOOK_SWITCH_OFF_AFTER_MS)
    await linkedRequest()
    expect(await deliver({ onSwitchedOff: switchedOff })).toBe(2)
    expect(switchedOff).toHaveBeenCalledExactlyOnceWith('test-workspace', created.id)
    expect((await repository.listWebhookEndpoints())[0]).toMatchObject({
      enabled: false,
      switchedOffAt: START + WEBHOOK_SWITCH_OFF_AFTER_MS,
    })

    // A switched-off endpoint gets nothing new, and turning it back on starts its failing streak afresh.
    await linkedRequest()
    vi.setSystemTime(START + 10 * 24 * 3_600_000)
    expect(await deliver({ onSwitchedOff: switchedOff })).toBe(0)
    await repository.updateWebhookEndpoint(created.id, { enabled: true }, Date.now())
    expect((await repository.listWebhookEndpoints())[0]).toMatchObject({ enabled: true, failingSince: undefined, switchedOffAt: undefined })
  })

  it('decides switch-off in the failed attempt’s own record, so a delivery that succeeded first keeps the endpoint on', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    await linkedRequest()
    await linkedRequest()
    const [first, second, third] = await repository.dueWebhookDeliveries(START, 10)
    const fail = async (delivery: typeof first, attempts: number, now: number) => {
      expect(await repository.claimWebhookDelivery(delivery.id, attempts, now, now + 60_000)).toBeDefined()
      return await repository.recordWebhookAttempt(
        delivery.id,
        attempts + 1,
        { outcome: 'retry', retryAt: now, responseStatus: 500, durationMs: 1 },
        now,
      )
    }
    expect(await fail(first, 0, START)).toEqual({ switchedOff: false })

    // Three days on, two workers finish together: the success is recorded first, then the failure.
    const later = START + WEBHOOK_SWITCH_OFF_AFTER_MS
    expect(await repository.claimWebhookDelivery(second.id, 0, later, later + 60_000)).toBeDefined()
    expect(
      await repository.recordWebhookAttempt(second.id, 1, { outcome: 'succeeded', responseStatus: 204, durationMs: 1 }, later),
    ).toEqual({
      switchedOff: false,
    })
    expect(await fail(first, 1, later)).toEqual({ switchedOff: false })
    expect((await repository.listWebhookEndpoints())[0]).toMatchObject({ id: created.id, enabled: true, failingSince: later })

    // A failure recorded while the streak is three days old switches it off, and nothing more is claimed for it.
    const offAt = later + WEBHOOK_SWITCH_OFF_AFTER_MS
    expect(await fail(third, 0, offAt)).toEqual({ switchedOff: true })
    expect(await repository.claimWebhookDelivery(first.id, 2, offAt, offAt + 60_000)).toBeUndefined()
    expect((await repository.listWebhookEndpoints())[0]).toMatchObject({ enabled: false, switchedOffAt: offAt })
  })

  it('sends nothing an endpoint switched off after the sweep read its deliveries, and resumes once it is back on', async () => {
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    const [due] = await repository.dueWebhookDeliveries(Date.now(), 10)
    await repository.updateWebhookEndpoint(created.id, { enabled: false }, Date.now())
    expect(await repository.claimWebhookDelivery(due.id, 0, Date.now(), Date.now() + 60_000)).toBeUndefined()

    await repository.updateWebhookEndpoint(created.id, { enabled: true }, Date.now())
    expect(await deliver()).toBe(1)
    expect(endpoint.received).toHaveLength(1)
  })

  it('ignores the result of an attempt whose claim lapsed, the endpoint’s failing streak included', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    await subscribe(['request.created'])
    await linkedRequest()
    const [due] = await repository.dueWebhookDeliveries(START, 10)
    expect(await repository.claimWebhookDelivery(due.id, 0, START, START + 60_000)).toBeDefined()
    expect(
      await repository.recordWebhookAttempt(due.id, 1, { outcome: 'retry', retryAt: START, responseStatus: 500, durationMs: 1 }, START),
    ).toEqual({
      switchedOff: false,
    })
    // Attempt two is claimed and lapses, attempt three is claimed, and only then does attempt two's success arrive.
    expect(await repository.claimWebhookDelivery(due.id, 1, START, START + 60_000)).toBeDefined()
    expect(await repository.claimWebhookDelivery(due.id, 2, START + 60_000, START + 120_000)).toBeDefined()
    await repository.recordWebhookAttempt(due.id, 2, { outcome: 'succeeded', responseStatus: 204, durationMs: 1 }, START + 61_000)

    expect((await repository.database.select().from(webhookDeliveries).all())[0]).toMatchObject({ status: 'pending', attempts: 3 })
    expect((await repository.listWebhookEndpoints())[0]).toMatchObject({ failingSince: START })
  })

  it('holds a workspace to its endpoint limit when two endpoints are saved at once', async () => {
    for (let index = 0; index < MAX_WEBHOOK_ENDPOINTS - 1; index++) await subscribe(['request.created'])
    const saved = await Promise.allSettled([subscribe(['request.created']), subscribe(['request.created'])])
    expect(saved.map(({ status }) => status).toSorted()).toEqual(['fulfilled', 'rejected'])
    expect(await repository.listWebhookEndpoints()).toHaveLength(MAX_WEBHOOK_ENDPOINTS)
  })

  it('sends one workspace’s deliveries while another’s receiver hangs, since every workspace shares the senders', async () => {
    await repository.listWebhookEndpoints()
    await repository.database
      .insert(organization)
      .values({ id: 'other-workspace', name: 'Other', slug: 'other', createdAt: new Date() })
      .run()
    const hanging = 'http://127.0.0.1:9/hangs'
    await subscribe(['request.created'], hanging)
    for (let index = 0; index < 20; index++) await linkedRequest()
    const other = await repository.scoped('other-workspace')
    await addEndpoint(other, { url: endpoint.url, events: ['request.created'] })
    await other.database
      .insert(user)
      .values({
        id: 'other-owner',
        name: 'Other',
        email: 'other@example.com',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        role: 'requester',
      })
      .run()
    await other.createRequest({
      name: 'Elsewhere',
      quantity: 1,
      ownerUserId: 'other-owner',
      sourceUrl: 'https://models.example.com/elsewhere',
    })

    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    const sending = deliver({
      send: async (url, body, headers) => {
        if (url === hanging) {
          await released
          return { kind: 'timeout', durationMs: 1 }
        }
        const result = await send(url, body, headers)
        release()
        return result
      },
    })
    await sending
    expect(endpoint.received).toHaveLength(1)
    expect(JSON.parse(endpoint.received[0].body).data.request.name).toBe('Elsewhere')
  })

  it('fails a delivery the receiver refuses with a 4xx without retrying it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    endpoint.state.status = 410
    await subscribe(['request.created'])
    await linkedRequest()
    expect(await deliver()).toBe(1)
    vi.setSystemTime(START + 2 * 24 * 3_600_000)
    expect(await deliver()).toBe(0)
    expect(endpoint.received).toHaveLength(1)
    expect((await repository.database.select().from(webhookDeliveries).all())[0]).toMatchObject({
      status: 'failed',
      attempts: 1,
      responseStatus: 410,
    })
  })

  it('delivers after a restart events recorded before it, and an attempt a dead sender claimed once its claim lapses', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    const { secret } = await subscribe(['copies.ready'])
    const id = await linkedRequest()
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 2 }, admin)

    // The process dies after the change commits and before anything is sent.
    await repository.close()
    await open()
    const [due] = await repository.dueWebhookDeliveries(Date.now(), 10)
    // A sender claims the attempt, then dies mid-send.
    expect(await repository.claimWebhookDelivery(due.id, 0, Date.now(), Date.now() + 60_000)).toMatchObject({ url: endpoint.url })
    await repository.close()
    await open()

    expect(await deliver()).toBe(0)
    vi.setSystemTime(START + 60_000)
    expect(await deliver()).toBe(1)
    expect(endpoint.received).toHaveLength(1)
    expect(verifySignature(secret, String(endpoint.received[0].headers['stlquest-signature']), endpoint.received[0].body)).toBe(true)
    expect((await repository.database.select().from(webhookDeliveries).all())[0]).toMatchObject({ status: 'succeeded', attempts: 2 })
  })

  it('sends a delivery again with the same id when the receiver accepted it and the sender died before recording that', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    await subscribe(['copies.ready'])
    const id = await linkedRequest()
    await service.moveCopies({ id, from: 'todo', to: 'done', count: 2 }, admin)

    // The receiver answers 2xx, then the process dies before the attempt is recorded.
    const crashed = vi.fn()
    const crashAfterSend: typeof send = async (...args) => {
      await send(...args)
      throw new Error('crashed before recording')
    }
    await deliver({ send: crashAfterSend, onError: crashed })
    expect(crashed).toHaveBeenCalledOnce()
    expect(endpoint.received).toHaveLength(1)
    await repository.close()
    await open()

    vi.setSystemTime(START + 60_000)
    expect(await deliver()).toBe(1)
    expect(await deliver()).toBe(0)
    expect(endpoint.received).toHaveLength(2)
    const [first, again] = endpoint.received
    expect(again.body).toBe(first.body)
    expect(again.headers['stlquest-event-id']).toBe(first.headers['stlquest-event-id'])
    expect(JSON.parse(again.body).id).toBe(first.headers['stlquest-event-id'])
    expect((await repository.database.select().from(webhookDeliveries).all())[0]).toMatchObject({ status: 'succeeded', attempts: 2 })
  })

  it('refuses private and loopback addresses on the hosted service and accepts them self-hosted', async () => {
    for (const url of ['http://127.0.0.1/hooks', 'http://10.0.0.5/hooks', 'http://localhost:8123/hooks', 'http://[::1]/hooks']) {
      expect(() => webhookEndpointUrl(url, true)).toThrow(WebhookEndpointError)
      expect(webhookEndpointUrl(url, false)).toBe(new URL(url).toString())
    }
    expect(() => webhookEndpointInput({ url: 'http://10.0.0.5/hooks', events: ['request.created'] }, { publicOnly: true })).toThrow(
      expect.objectContaining({ reason: 'private_address' }),
    )
    expect(webhookEndpointUrl('https://hooks.example.com/stl', true)).toBe('https://hooks.example.com/stl')

    // The hosted sender also refuses at connect time, which covers names that resolve to a private address.
    expect(await webhookSender({ guarded: true })(endpoint.url, '{}', {})).toMatchObject({ kind: 'network' })
    expect(endpoint.received).toEqual([])
  })

  it('stores the signing secret encrypted and refuses a bad endpoint', async () => {
    const { secret, endpoint: created } = await subscribe(['request.created'])
    expect(secret).toMatch(/^whsec_[\w-]{43}$/)
    expect(JSON.stringify(await repository.database.select().from(webhookDeliveries).all())).not.toContain(secret)
    expect(created).toMatchObject({ url: endpoint.url, events: ['request.created'], enabled: true })
    const stored = await repository.database.query.webhookEndpoints.findFirst()
    expect(stored?.secretEncrypted).not.toContain(secret)
    expect(() => webhookEndpointInput({ url: 'ftp://example.com', events: ['request.created'] }, { publicOnly: false })).toThrow(
      expect.objectContaining({ reason: 'invalid_url' }),
    )
    expect(() => webhookEndpointInput({ url: endpoint.url, events: [] }, { publicOnly: false })).toThrow(
      expect.objectContaining({ reason: 'no_events' }),
    )
  })

  it('times out a receiver that does not answer within the limit', async () => {
    const silent = http.createServer(() => undefined)
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const { port } = silent.address() as { port: number }
    try {
      expect(await webhookSender({ guarded: false, timeoutMs: 100 })(`http://127.0.0.1:${port}/`, '{}', {})).toMatchObject({
        kind: 'timeout',
      })
    } finally {
      silent.closeAllConnections()
      await new Promise((resolve) => silent.close(resolve))
    }
  })

  it('prunes deliveries past the 30-day log with the events they leave behind', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    await subscribe(['request.created'])
    await linkedRequest()
    await deliver()
    vi.setSystemTime(START + WEBHOOK_DELIVERY_RETENTION_MS - 1)
    await linkedRequest()
    await deliver()

    expect(await pruneWebhookDeliveries(repository, START + WEBHOOK_DELIVERY_RETENTION_MS + 1)).toBe(1)
    const kept = START + WEBHOOK_DELIVERY_RETENTION_MS - 1
    expect((await repository.database.select().from(webhookDeliveries).all()).map(({ createdAt }) => createdAt)).toEqual([kept])
    expect((await repository.database.select().from(webhookOutbox).all()).map(({ createdAt }) => createdAt)).toEqual([kept])
  })

  it('lets only admins manage endpoints through the service, counting each new one in telemetry', async () => {
    const prepare = () =>
      webhookEndpointFormInput({ url: endpoint.url, events: ['copies.ready', 'request.created'] }, { publicOnly: false })
    await expect(service.createWebhookEndpoint(prepare, requester)).rejects.toMatchObject({ status: 403 })
    await expect(service.webhookEndpoints(requester)).rejects.toMatchObject({ status: 403 })

    captureService.mockClear()
    const { endpoint: created, secret } = await service.createWebhookEndpoint(prepare, admin)
    expect(created).toMatchObject({ url: endpoint.url, events: ['request.created', 'copies.ready'], enabled: true })
    expect(created).not.toHaveProperty('secretEncrypted')
    expect(secret).toMatch(/^whsec_/)
    expect(captureService).toHaveBeenCalledWith('admin', 'webhook_endpoint_created', { event_count: 2 })

    await service.updateWebhookEndpoint(created.id, { events: ['plate.failed'], enabled: false }, admin)
    expect(await service.webhookEndpoints(admin)).toMatchObject([{ events: ['plate.failed'], enabled: false }])
    await expect(service.updateWebhookEndpoint(created.id, { events: [] }, admin)).rejects.toMatchObject({ status: 400 })
    await expect(service.updateWebhookEndpoint(created.id, { enabled: true }, requester)).rejects.toMatchObject({ status: 403 })
    await service.deleteWebhookEndpoint(created.id, admin)
    await expect(service.deleteWebhookEndpoint(created.id, admin)).rejects.toMatchObject({ status: 404 })
  })

  it('checks the caller before the URL when the settings form adds an endpoint, and refuses a bad one in their language', async () => {
    const german = new Request('http://localhost', { headers: { 'accept-language': 'de-DE,de;q=0.9' } })
    const prepare = (url: string, events: string[] = ['request.created']) =>
      vi.fn(() => webhookEndpointFormInput({ url, events }, { publicOnly: true }))
    const refusal = (url: string, events?: string[]) =>
      withRequestLocale(german, () =>
        service.createWebhookEndpoint(prepare(url, events), admin).then(
          () => undefined,
          (error: unknown) => error,
        ),
      )

    // A requester learns nothing about which URLs would pass: the URL is not even looked at.
    const unchecked = prepare('http://10.0.0.5/hooks')
    await expect(service.createWebhookEndpoint(unchecked, requester)).rejects.toMatchObject({ status: 403 })
    expect(unchecked).not.toHaveBeenCalled()

    for (const [url, events, message] of [
      [
        'http://10.0.0.5/hooks',
        undefined,
        'gib eine öffentliche Adresse ein; dieser Dienst kann nicht an private oder Loopback-Adressen senden',
      ],
      ['ftp://hooks.example.com', undefined, 'gib eine http- oder https-Adresse ohne Benutzername und Passwort ein'],
    ] as const) {
      const refused = await refusal(url, events)
      expect(refused).toBeInstanceOf(Response)
      expect((refused as Response).status).toBe(400)
      await expect((refused as Response).text()).resolves.toBe(message)
    }
    expect(await repository.listWebhookEndpoints()).toEqual([])
  })

  it('sends a signed test event to one endpoint whatever it asks for, and refuses one that is off', async () => {
    const { endpoint: created, secret } = await subscribe(['plate.failed'])
    const other = await subscribe(['plate.failed'])
    await service.sendWebhookTestEvent(created.id, admin)
    expect(await deliver()).toBe(1)

    expect(endpoint.received).toHaveLength(1)
    const [{ headers, body }] = endpoint.received
    expect(verifySignature(secret, String(headers['stlquest-signature']), body)).toBe(true)
    expect(JSON.parse(body)).toMatchObject({ type: 'webhook.test', data: { endpoint_id: created.id } })
    expect(await service.webhookDeliveries(other.endpoint.id, admin)).toEqual([])

    await service.updateWebhookEndpoint(created.id, { enabled: false }, admin)
    await expect(service.sendWebhookTestEvent(created.id, admin)).rejects.toMatchObject({ status: 409 })
    await expect(service.sendWebhookTestEvent('gone', admin)).rejects.toMatchObject({ status: 404 })
    await expect(service.sendWebhookTestEvent(created.id, requester)).rejects.toMatchObject({ status: 403 })
  })

  it('resends a failed delivery from its first attempt with the same ids, and nothing that has not failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    endpoint.state.status = 410
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    await deliver()
    const [failed] = await service.webhookDeliveries(created.id, admin)
    expect(failed).toMatchObject({ type: 'request.created', status: 'failed', attempts: 1, responseStatus: 410 })

    endpoint.state.status = 204
    await expect(service.resendWebhookDelivery(failed.id, requester)).rejects.toMatchObject({ status: 403 })
    await service.resendWebhookDelivery(failed.id, admin)
    const [resent] = await service.webhookDeliveries(created.id, admin)
    // A fresh run shows no outcome until its first attempt, not the failure it replaced.
    expect(resent).toEqual({
      id: failed.id,
      type: 'request.created',
      status: 'pending',
      attempts: 0,
      createdAt: START,
      nextAttemptAt: START,
    })
    expect(await deliver()).toBe(1)

    expect(endpoint.received).toHaveLength(2)
    expect(endpoint.received[1].headers['stlquest-event-id']).toBe(endpoint.received[0].headers['stlquest-event-id'])
    expect(endpoint.received[1].body).toBe(endpoint.received[0].body)
    expect(await service.webhookDeliveries(created.id, admin)).toMatchObject([
      { id: failed.id, status: 'succeeded', attempts: 1, responseStatus: 204 },
    ])
    await expect(service.resendWebhookDelivery(failed.id, admin)).rejects.toMatchObject({ status: 409 })
  })

  it('gives a resent delivery a full run of attempts, retried on the first delays again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    endpoint.state.status = 500
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    for (let attempt = 1; attempt <= WEBHOOK_MAX_ATTEMPTS; attempt++) {
      await deliver()
      vi.setSystemTime(Date.now() + WEBHOOK_RETRY_DELAYS_MS[Math.min(attempt, WEBHOOK_RETRY_DELAYS_MS.length) - 1])
    }
    const [failed] = await service.webhookDeliveries(created.id, admin)
    expect(failed).toMatchObject({ status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS })

    await service.resendWebhookDelivery(failed.id, admin)
    const resentAt = Date.now()
    await deliver()
    expect(await service.webhookDeliveries(created.id, admin)).toMatchObject([
      { status: 'pending', attempts: 1, nextAttemptAt: resentAt + WEBHOOK_RETRY_DELAYS_MS[0] },
    ])
    expect(endpoint.received).toHaveLength(WEBHOOK_MAX_ATTEMPTS + 1)
  })

  it('never lets a sender still holding an attempt from before a resend record over the resent run', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    const [due] = await repository.dueWebhookDeliveries(START, 10)
    // One sender claims the first attempt and stalls past its hold, so a later sweep takes the delivery over, and the
    // receiver refuses that attempt for good.
    expect(await repository.claimWebhookDelivery(due.id, 0, START, START + 1_000)).toBeDefined()
    expect(await repository.claimWebhookDelivery(due.id, 1, START + 2_000, START + 3_000)).toBeDefined()
    await repository.recordWebhookAttempt(due.id, 2, { outcome: 'failed', responseStatus: 410, durationMs: 1 }, START + 2_500)
    vi.setSystemTime(START + 3_000)
    await service.resendWebhookDelivery(due.id, admin)
    const [resent] = await repository.dueWebhookDeliveries(START + 3_000, 10)
    expect(await repository.claimWebhookDelivery(resent.id, resent.attempts, START + 3_000, START + 63_000)).toBeDefined()

    // The stalled sender finally hears back about the first attempt, while the resent run's first attempt is in flight.
    await repository.recordWebhookAttempt(due.id, 1, { outcome: 'succeeded', responseStatus: 204, durationMs: 1 }, START + 4_000)
    const [delivery] = await service.webhookDeliveries(created.id, admin)
    expect(delivery).toMatchObject({ status: 'pending', attempts: 1 })
    expect(delivery.responseStatus).toBeUndefined()
  })

  it('keeps a delivery resent near the end of the log, and its event, for the whole retention period after the resend', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    endpoint.state.status = 410
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    await deliver()
    const [failed] = await service.webhookDeliveries(created.id, admin)
    const resentAt = START + WEBHOOK_DELIVERY_RETENTION_MS - 3_600_000
    vi.setSystemTime(resentAt)
    endpoint.state.status = 500
    await service.resendWebhookDelivery(failed.id, admin)
    await deliver()

    expect(await pruneWebhookDeliveries(repository, START + WEBHOOK_DELIVERY_RETENTION_MS + 1)).toBe(0)
    expect(await service.webhookDeliveries(created.id, admin)).toMatchObject([
      { id: failed.id, status: 'pending', attempts: 1, createdAt: resentAt },
    ])
    expect(await repository.database.select().from(webhookOutbox).all()).toHaveLength(1)
    expect(await pruneWebhookDeliveries(repository, resentAt + WEBHOOK_DELIVERY_RETENTION_MS + 1)).toBe(1)
    expect(await repository.database.select().from(webhookOutbox).all()).toEqual([])
  })

  it('lists an endpoint’s deliveries newest first, with when a pending one is next due', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    endpoint.state.status = 500
    const { endpoint: created } = await subscribe(['request.created'])
    await linkedRequest()
    await deliver()
    vi.setSystemTime(START + 1_000)
    await linkedRequest()

    expect(await service.webhookDeliveries(created.id, admin)).toMatchObject([
      { status: 'pending', attempts: 0, nextAttemptAt: START + 1_000, createdAt: START + 1_000 },
      { status: 'pending', attempts: 1, responseStatus: 500, nextAttemptAt: START + WEBHOOK_RETRY_DELAYS_MS[0], createdAt: START },
    ])
  })

  it('emails each owner and admin in their language when an endpoint is switched off, naming it without its query', async () => {
    const { endpoint: created } = await subscribe(['request.created'], `${endpoint.url}?token=receiver-secret`)
    const workspaceId = (await repository.database.select({ id: organization.id }).from(organization).get())!.id
    const now = new Date()
    await repository.database
      .insert(user)
      .values({
        id: 'owner',
        name: 'Owner',
        email: 'owner-admin@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        locale: 'de',
      })
      .run()
    await repository.database
      .insert(member)
      .values([
        { id: 'm-owner', organizationId: workspaceId, userId: 'owner', role: 'owner', createdAt: now },
        { id: 'm-admin', organizationId: workspaceId, userId: admin.id, role: 'admin', createdAt: now },
        { id: 'm-requester', organizationId: workspaceId, userId: requester.id, role: 'member', createdAt: now },
      ])
      .run()
    const sent: { to: string; subject: string; text: string }[] = []
    const email = { send: vi.fn(async (message: { to: string; subject: string; text: string }) => void sent.push(message)) }

    const count = await emailWebhookSwitchedOff({
      repository,
      workspaceId,
      endpointId: created.id,
      email: email as unknown as EmailDelivery,
      hosted: false,
      appUrl: 'https://print.example.com',
      onError: vi.fn(),
    })

    expect(count).toBe(2)
    expect(sent.map(({ to }) => to).sort()).toEqual(['op@example.com', 'owner-admin@example.com'])
    const german = sent.find(({ to }) => to === 'owner-admin@example.com')!
    expect(german.subject).toContain('abgeschaltet')
    expect(german.text).toContain(`127.0.0.1:${new URL(endpoint.url).port}/hooks`)
    expect(german.text).toContain('https://print.example.com/settings/webhooks')
    expect(sent.every(({ text }) => !text.includes('receiver-secret'))).toBe(true)
    expect(
      await emailWebhookSwitchedOff({
        repository,
        workspaceId,
        endpointId: 'gone',
        email: email as unknown as EmailDelivery,
        hosted: false,
        appUrl: undefined,
        onError: vi.fn(),
      }),
    ).toBe(0)
  })
})
