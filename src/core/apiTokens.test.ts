import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { user } from '../db/schema'
import { API_TOKEN_SCOPES, apiScopeAllows, MAX_API_TOKENS, type ApiTokenScope } from './apiTokens'
import { STLQuestService } from './services'
import type { Identity } from './types'

const admin: Identity = { id: 'admin', email: 'admin@example.com', name: 'Ada Admin', role: 'admin' }
const requester: Identity = { id: 'requester', email: 'requester@example.com', name: 'Rey', role: 'requester' }

describe('API tokens', () => {
  let root: string
  let repository: DrizzleRepository
  let service: STLQuestService
  const capture = vi.fn()
  const publish = vi.fn()

  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-api-tokens-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    const now = new Date()
    for (const identity of [admin, requester]) {
      await repository.database
        .insert(user)
        .values({ ...identity, emailVerified: true, createdAt: now, updatedAt: now, role: 'requester' })
        .run()
    }
    await repository.addWorkspaceMember(admin.id, 'admin')
    capture.mockClear()
    publish.mockClear()
    service = new STLQuestService(
      repository,
      new LocalAssetStore(path.join(root, 'assets')),
      new UploadStaging(path.join(root, 'staging')),
      { publish },
      { capture, exception: async () => undefined },
      { remove: async () => undefined },
    )
  })

  afterEach(async () => {
    await repository.close()
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  it('lists a new token by name, scope, and creator, never by its hash', async () => {
    await service.createApiToken({ name: '  Website  ', scope: 'write' }, 'hash', admin)

    const tokens = await service.listApiTokens(admin)

    expect(tokens).toEqual([
      {
        id: expect.any(String),
        name: 'Website',
        scope: 'write',
        createdAt: expect.any(Number),
        createdBy: { id: 'admin', name: 'Ada Admin' },
      },
    ])
  })

  it('announces a new token and counts it by scope alone', async () => {
    await service.createApiToken({ name: 'Website', scope: 'read' }, 'hash', admin)

    expect({ published: publish.mock.calls, captured: capture.mock.calls }).toEqual({
      published: [['settings.changed']],
      captured: [['admin', 'api_token_created', { scope: 'read' }]],
    })
  })

  it('revokes a token and announces it', async () => {
    const { id } = await service.createApiToken({ name: 'Website', scope: 'read' }, 'hash', admin)
    publish.mockClear()

    await service.revokeApiToken(id, admin)

    expect({ tokens: await service.listApiTokens(admin), published: publish.mock.calls }).toEqual({
      tokens: [],
      published: [['settings.changed']],
    })
  })

  it('refuses to revoke another workspace’s token', async () => {
    const other = await repository.scoped((await repository.createWorkspace(admin, 'Other')).id)
    await other.createApiToken(
      { id: 'theirs', name: 'Theirs', scope: 'read', tokenHash: 'their-hash', createdBy: admin.id },
      Date.now(),
      20,
    )

    const refusal = await service.revokeApiToken('theirs', admin).catch((error: Response) => error.status)

    expect({ refusal, kept: (await other.listApiTokens()).map(({ id }) => id) }).toEqual({ refusal: 404, kept: ['theirs'] })
  })

  it('refuses a blank name', async () => {
    await expect(service.createApiToken({ name: '   ', scope: 'read' }, 'hash', admin)).rejects.toMatchObject({ status: 400 })
  })

  it(`refuses a token past ${MAX_API_TOKENS}`, async () => {
    for (let index = 0; index < MAX_API_TOKENS; index++)
      await service.createApiToken({ name: `Token ${index}`, scope: 'read' }, `hash-${index}`, admin)

    await expect(service.createApiToken({ name: 'One more', scope: 'read' }, 'hash-more', admin)).rejects.toMatchObject({ status: 409 })
  })

  it('lets only admins see, create, or revoke tokens', async () => {
    const { id } = await service.createApiToken({ name: 'Website', scope: 'read' }, 'hash', admin)

    const refusals = await Promise.all([
      service.listApiTokens(requester).catch((error: Response) => error.status),
      service.createApiToken({ name: 'Mine', scope: 'write' }, 'other', requester).catch((error: Response) => error.status),
      service.revokeApiToken(id, requester).catch((error: Response) => error.status),
    ])

    expect(refusals).toEqual([403, 403, 403])
  })

  it('forgets the tokens of a member who leaves the workspace', async () => {
    await service.createApiToken({ name: 'Website', scope: 'read' }, 'hash', admin)

    await repository.removeWorkspaceMember(admin.id)

    expect(await repository.listApiTokens()).toEqual([])
  })

  it('refuses a token to a super admin impersonating an admin, since it would outlive the session', async () => {
    await expect(
      service.createApiToken({ name: 'Website', scope: 'read' }, 'hash', { ...admin, impersonatedBy: 'super' }),
    ).rejects.toMatchObject({ status: 403 })
    expect(await repository.listApiTokens()).toEqual([])
  })

  it('forgets the tokens of an admin made a member, so making them admin again brings none back', async () => {
    await service.createApiToken({ name: 'Website', scope: 'read' }, 'hash', admin)

    await repository.setWorkspaceMemberRole(admin.id, 'member')
    await repository.setWorkspaceMemberRole(admin.id, 'admin')

    expect(await repository.listApiTokens()).toEqual([])
  })
})

describe('apiScopeAllows', () => {
  it('lets a write token read, keeps a read token to reading, and keeps estimates to estimate tokens alone', () => {
    const scopes = ['read', 'write', 'estimate'] as const
    const allowed = scopes.flatMap((scope) =>
      scopes.filter((needed) => apiScopeAllows(scope, needed)).map((needed) => `${scope}→${needed}`),
    )

    expect(allowed).toEqual(['read→read', 'write→read', 'write→write', 'estimate→estimate'])
  })

  it('lets a scope this release does not know do nothing', () => {
    const unknown = 'admin' as ApiTokenScope

    expect(API_TOKEN_SCOPES.filter((needed) => apiScopeAllows(unknown, needed))).toEqual([])
  })
})
