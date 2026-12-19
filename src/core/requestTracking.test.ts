import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { user } from '../db/schema'
import { STLQuestService } from './services'
import { isTrackingToken, trackingPath } from './tracking'
import type { EventBus, Identity, Telemetry } from './types'

const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
const member: Identity = { id: 'member', email: 'member@example.com', name: 'Member', role: 'requester' }
const customer = { name: 'Casey Customer', email: 'casey@example.com' }
const link = { name: 'Bracket', quantity: 5, sourceUrl: 'https://example.com/models/bracket', requestedPrintType: 'filament' } as const

describe('request tracking', () => {
  let root: string
  let data: string
  let repository: DrizzleRepository
  let service: STLQuestService
  let events: EventBus
  let telemetry: Telemetry & { capture: Mock<Telemetry['capture']> }

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tracking-'))
    data = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tracking-data-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    const now = new Date()
    for (const identity of [admin, member]) {
      await repository.database
        .insert(user)
        .values({ id: identity.id, name: identity.name, email: identity.email, emailVerified: true, createdAt: now, updatedAt: now })
        .run()
    }
    const assets = new LocalAssetStore(root)
    const staging = new UploadStaging(data)
    await Promise.all([assets.initialize(), staging.initialize()])
    events = { publish: vi.fn() }
    telemetry = { capture: vi.fn<Telemetry['capture']>(), exception: async () => undefined }
    service = new STLQuestService(repository, assets, staging, events, telemetry, { remove: async () => undefined })
  })

  afterEach(async () => {
    await repository.close()
    await Promise.all([fs.promises.rm(root, { recursive: true }), fs.promises.rm(data, { recursive: true })])
  })

  const track = async (token: string, view = false) => {
    const found = await repository.requestForTrackingToken(token)
    return found && (await service.trackedRequest(found.requestId, found.workspace.name, { view }))
  }

  it('lets an admin enter a request for a contact without an account', async () => {
    const id = await service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, admin)

    const stored = await service.getRequest(id)
    const [asAdmin] = (await service.listRequests(admin)).requests
    const [asMember] = (await service.listRequests(member)).requests

    expect({ owner: stored?.ownerUserId, contact: stored?.contact }).toEqual({ owner: null, contact: customer })
    expect(asAdmin).toMatchObject({ requesterId: `contact:${id}`, requesterName: customer.name, contact: customer, mine: false })
    expect(asMember).toMatchObject({ requesterName: customer.name, mine: false, canEdit: false })
    expect(asMember).not.toHaveProperty('contact')
    expect(asMember).not.toHaveProperty('trackingToken')
  })

  it('groups every request for one contact under one requester', async () => {
    const first = await service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, admin)
    const second = await service.createLinkedRequest(
      { ...link, name: 'Hinge', requester: { kind: 'contact', name: customer.name, email: 'Casey@Example.com' } },
      admin,
    )
    const other = await service.createLinkedRequest(
      { ...link, name: 'Clip', requester: { kind: 'contact', name: 'Robin', email: 'robin@example.com' } },
      admin,
    )

    const ids = new Map((await service.listRequests(admin)).requests.map((request) => [request.id, request.requesterId]))

    expect(ids.get(second)).toBe(ids.get(first))
    expect(ids.get(other)).not.toBe(ids.get(first))
  })

  it('refuses a contact from anyone but an admin', async () => {
    await expect(service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, member)).rejects.toMatchObject({
      status: 403,
    })
  })

  it('lets an admin enter a request for another member, who then owns it', async () => {
    await repository.addWorkspaceMember(member.id, 'member')

    const id = await service.createLinkedRequest({ ...link, requester: { kind: 'member', userId: member.id } }, admin)

    expect((await service.getRequest(id))?.ownerUserId).toBe(member.id)
    expect((await service.listRequests(member)).requests[0]).toMatchObject({ mine: true, requesterId: member.id })
  })

  it('refuses a member named by anyone but an admin, or someone outside the workspace', async () => {
    await expect(service.createLinkedRequest({ ...link, requester: { kind: 'member', userId: admin.id } }, member)).rejects.toMatchObject({
      status: 403,
    })
    await expect(service.createLinkedRequest({ ...link, requester: { kind: 'member', userId: 'stranger' } }, admin)).rejects.toMatchObject({
      status: 404,
    })
  })

  it('finds a contact’s request by the contact’s name, and by their email for admins', async () => {
    await service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, admin)

    expect((await service.listRequests(admin, false, { query: 'casey' })).requests.map(({ name }) => name)).toEqual(['Bracket'])
    expect((await service.listRequests(admin, false, { query: 'casey@example.com' })).requests.map(({ name }) => name)).toEqual(['Bracket'])
  })

  it('keeps a contact’s request in every request list and count', async () => {
    const id = await service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, admin)

    expect((await repository.listRequests()).map((request) => request.id)).toEqual([id])
    expect((await repository.queryRequests()).facets).toMatchObject({ total: 1, available: 1 })
  })

  it('gives each request its own tracking link, shown to its requester and admins', async () => {
    const mine = await service.createLinkedRequest(link, member)
    const theirs = await service.createLinkedRequest(link, admin)

    const visible = (await service.listRequests(member)).requests.map(({ id, trackingToken }) => ({ id, trackingToken }))
    const tokens = [(await service.getRequest(mine))!.trackingToken, (await service.getRequest(theirs))!.trackingToken]

    expect(tokens.every(isTrackingToken)).toBe(true)
    expect(tokens[0]).not.toBe(tokens[1])
    expect(visible).toEqual(
      expect.arrayContaining([
        { id: mine, trackingToken: tokens[0] },
        { id: theirs, trackingToken: undefined },
      ]),
    )
    expect(trackingPath(tokens[0])).toBe(`/track/${tokens[0]}`)
  })

  it('shows how many copies sit in each stage, and nothing about who asked', async () => {
    const id = await service.createLinkedRequest(
      { ...link, notes: 'Matte black please', requester: { kind: 'contact', ...customer } },
      admin,
    )
    await service.moveCopies({ id, from: 'todo', to: 'in_progress', count: 2 }, admin)

    const tracked = await track((await service.getRequest(id))!.trackingToken)

    expect(tracked).toEqual({
      name: 'Bracket',
      quantity: 5,
      hasCover: false,
      archived: false,
      stages: [
        { id: 'todo', count: 3 },
        { id: 'up_next', count: 0 },
        { id: 'in_progress', count: 2 },
        { id: 'post_processing', count: 0 },
        { id: 'done', count: 0 },
      ],
      workspace: { name: expect.any(String), hasLogo: false },
    })
  })

  it('stops the old link working once an admin replaces it', async () => {
    const id = await service.createLinkedRequest(link, member)
    const old = (await service.getRequest(id))!.trackingToken

    const replacement = await service.rotateTrackingToken(id, admin)

    expect(await track(old)).toBeUndefined()
    expect((await track(replacement))?.name).toBe(link.name)
    await expect(service.rotateTrackingToken(id, member)).rejects.toMatchObject({ status: 403 })
    await expect(service.rotateTrackingToken('missing', admin)).rejects.toMatchObject({ status: 404 })
  })

  it('counts opening the tracking page once, by the request alone, and not its refreshes', async () => {
    const id = await service.createLinkedRequest(link, member)
    const token = (await service.getRequest(id))!.trackingToken
    telemetry.capture.mockClear()

    await track(token, true)
    await track(token)
    await track(token)

    expect(telemetry.capture.mock.calls).toEqual([[id, 'request_tracking_viewed', {}]])
  })

  it('repeats a contact’s print for the same contact', async () => {
    const id = await service.createLinkedRequest({ ...link, requester: { kind: 'contact', ...customer } }, admin)

    const repeated = await service.repeatRequest(id, 1, admin)

    expect((await service.getRequest(repeated))?.contact).toEqual(customer)
  })
})
