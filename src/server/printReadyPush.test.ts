import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expoPushSender } from '../adapters/expoPush'
import { EXPO_ACCESS_TOKEN, FakeExpo } from '../adapters/fakeExpo'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { printReadyDestination } from '../core/notifications'
import { STLQuestService } from '../core/services'
import type { Identity, Telemetry } from '../core/types'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { session, user } from '../db/schema'
import type { EmailMessage } from '../adapters/email'
import { deliveryTracker, emailNotifier, type DeliveryTracker, type WorkspaceMailer } from './notifications'
import { everyChannel, pushNotifier } from './pushNotifications'

const WORKSPACE = 'test-workspace'
const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
const requester: Identity = { id: 'requester', email: 'owner@example.com', name: 'Owner', role: 'requester' }
const PHONE = 'ExponentPushToken[phone]'
const TABLET = 'ExponentPushToken[tablet]'

let root: string
let repository: DrizzleRepository
let service: STLQuestService
let deliveries: DeliveryTracker
let expo: FakeExpo
let capture: ReturnType<typeof vi.fn<Telemetry['capture']>>
/** The workspace's mail server; none unless a test sets one up. */
let mailer: WorkspaceMailer | undefined
let emails: EmailMessage[]

beforeEach(async () => {
  root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-print-ready-push-'))
  repository = await DrizzleRepository.create(createDatabase(':memory:'))
  const now = new Date()
  for (const identity of [admin, requester]) {
    await repository.database
      .insert(user)
      .values({ id: identity.id, name: identity.name, email: identity.email, emailVerified: true, createdAt: now, updatedAt: now })
      .run()
  }
  await repository.addWorkspaceMember(admin.id, 'owner')
  await repository.addWorkspaceMember(requester.id, 'member')
  for (const [index, token] of [PHONE, TABLET].entries()) {
    const sessionId = `session-${index}`
    const expiresAt = new Date(now.getTime() + 60_000)
    await repository.database
      .insert(session)
      .values({ id: sessionId, token: sessionId, userId: requester.id, expiresAt, createdAt: now, updatedAt: now })
      .run()
    await repository.registerPushDevice({ token, userId: requester.id, sessionId }, index)
  }
  expo = new FakeExpo()
  await expo.start()
  deliveries = deliveryTracker()
  capture = vi.fn<Telemetry['capture']>()
  const telemetry: Telemetry = { capture, exception: () => undefined }
  const assets = new LocalAssetStore(path.join(root, 'prints'))
  const staging = new UploadStaging(path.join(root, 'data'))
  await Promise.all([assets.initialize(), staging.initialize()])
  mailer = undefined
  emails = []
  const email = emailNotifier({
    mailer: async () => mailer,
    telemetry,
    workspaceId: WORKSPACE,
    workspaceName: async () => 'Print lab',
    branding: async () => ({}),
    appUrl: () => 'https://print.example',
    deliveries,
    recipientLocale: async () => undefined,
    unsubscribeToken: () => 'token',
  })
  const push = pushNotifier({
    sender: expoPushSender({
      accessToken: EXPO_ACCESS_TOKEN,
      origin: expo.origin,
      onUnregistered: (tokens) => repository.forgetPushTokens(tokens),
      log: () => undefined,
      sleep: async () => undefined,
      later: () => undefined,
    }),
    pushTokens: (userId) => repository.pushTokens(userId),
    workspaceId: WORKSPACE,
    telemetry,
    deliveries,
    recipientLocale: (userId) => repository.userLocale(userId),
  })
  service = new STLQuestService(
    repository,
    assets,
    staging,
    { publish: () => undefined },
    telemetry,
    { remove: async () => undefined },
    async () => undefined,
    everyChannel([email, push]),
  )
})

afterEach(async () => {
  await expo.stop()
  await repository.close()
  await fs.promises.rm(root, { recursive: true, force: true })
})

async function request(name = 'Bracket', quantity = 2) {
  return await repository.createRequest({ name, quantity, ownerUserId: requester.id, sourceUrl: 'https://example.com/model' })
}

/** Moves copies and waits for every notification the move started. */
async function move(moves: { id: string; from: string; to: string; count: number }[], actor = admin) {
  await service.moveCopiesBatch(moves, actor)
  expect(await deliveries.drain(5_000)).toBe(true)
}

/** Gives the workspace a working mail server. */
function withMailServer() {
  mailer = {
    delivery: { send: async (message) => void emails.push(message), verify: async () => undefined },
    relayed: false,
    ownServer: true,
  }
}

describe('print-ready push', () => {
  it('emails and pushes the requester when the workspace has a mail server', async () => {
    withMailServer()
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }])

    expect(emails.map(({ to }) => to)).toEqual([requester.email])
    expect(expo.sent().map(({ to }) => to)).toEqual([PHONE, TABLET])
  })

  it('still emails the requester when Expo is down', async () => {
    withMailServer()
    expo.script('send', { status: 503 })
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }])

    expect(emails.map(({ to }) => to)).toEqual([requester.email])
    expect(expo.received).toHaveLength(1)
    expect(capture).not.toHaveBeenCalledWith(requester.id, 'print_ready_push_sent', expect.anything())
  })

  it('pushes one notice to each of the requester’s phones when copies reach Ready, with no mail server', async () => {
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }])

    expect(expo.sent()).toEqual(
      [PHONE, TABLET].map((to) => expect.objectContaining({ to, data: { path: printReadyDestination(WORKSPACE) } })),
    )
    expect(expo.sent()[0]).toMatchObject({ title: 'Your print is ready', body: 'A copy of your requests is ready to collect.' })
    expect(capture).toHaveBeenCalledWith(requester.id, 'print_ready_push_sent', { request_count: 1, copy_count: 1, device_count: 2 })
  })

  it('pushes once per phone for several requests that reach Ready together', async () => {
    const first = await request('Bracket')
    const second = await request('Hinge')

    await move([
      { id: first, from: 'todo', to: 'done', count: 2 },
      { id: second, from: 'todo', to: 'done', count: 1 },
    ])

    expect(expo.sent()).toEqual([PHONE, TABLET].map((to) => expect.objectContaining({ to, title: 'Your prints are ready' })))
  })

  it('pushes nothing for a move to an earlier stage', async () => {
    const id = await request()

    await move([{ id, from: 'todo', to: 'post_processing', count: 1 }])

    expect(expo.received).toEqual([])
  })

  it('pushes nothing to a requester who moved their own prints', async () => {
    await repository.addWorkspaceMember(requester.id, 'admin')
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }], { ...requester, role: 'admin' })

    expect(expo.received).toEqual([])
  })

  it('pushes nothing to a requester who turned print-ready notices off', async () => {
    await service.setNotificationPreference('print-ready', false, requester)
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }])

    expect(expo.received).toEqual([])
  })

  it('stops pushing to a phone once it signs out', async () => {
    await repository.database.delete(session).where(eq(session.id, 'session-0')).run()
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }])

    expect(expo.sent().map(({ to }) => to)).toEqual([TABLET])
  })

  it('forgets a phone Expo no longer knows and keeps pushing to the others', async () => {
    expo.script('send', {
      status: 200,
      body: {
        data: [
          { status: 'error', details: { error: 'DeviceNotRegistered' } },
          { status: 'ok', id: 'ticket-tablet' },
        ],
      },
    })
    const id = await request()

    await move([{ id, from: 'todo', to: 'done', count: 1 }])

    expect(await repository.pushTokens(requester.id)).toEqual([TABLET])
  })
})
