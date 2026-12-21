import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiTokenScope } from '../core/apiTokens'

const readToken = `stlq_api_${'r'.repeat(43)}`
const writeToken = `stlq_api_${'w'.repeat(43)}`
const otherToken = `stlq_api_${'o'.repeat(43)}`
let temporary: string
let workspaces: { home: string; other: string }

function call(token: string | undefined, url = 'http://localhost/api/v1/printers', method = 'GET') {
  return new Request(url, { method, headers: token ? { authorization: `Bearer ${token}` } : {} })
}

async function printers(token: string | undefined) {
  const { listPrinters } = await import('./apiV1')
  return await listPrinters({ request: call(token) })
}

async function seeded<T>(work: (seed: import('../db/repository').DrizzleRepository) => Promise<T>) {
  const { DrizzleRepository } = await import('../db/repository')
  const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR!, 'stlquest.sqlite'))
  try {
    return await work(seed)
  } finally {
    await seed.close()
  }
}

describe('API v1', () => {
  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-api-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { user } = await import('../db/schema')
    const { hashToken } = await import('./app')
    workspaces = await seeded(async (seed) => {
      const now = new Date()
      for (const id of ['owner', 'helper'])
        await seed.database
          .insert(user)
          .values({ id, name: id, email: `${id}@example.com`, emailVerified: true, createdAt: now, updatedAt: now, role: 'requester' })
          .run()
      const home = await seed.createWorkspace({ id: 'owner' }, 'Home')
      const other = await seed.createWorkspace({ id: 'owner' }, 'Other')
      const homeRepository = await seed.scoped(home.id)
      await homeRepository.addWorkspaceMember('helper', 'admin')
      await homeRepository.changeInventory('printers', () => [
        { id: 'mk4', name: 'Prusa MK4', printType: 'filament', widthMm: 250, depthMm: 210, heightMm: 220 },
        { id: 'old', name: 'Retired', printType: 'resin', archived: true },
      ])
      await homeRepository.changeInventory('consumables', () => [
        { id: 'black', kind: 'filament', name: 'PLA Black', colour: { name: 'Black', hex: '#000000' }, pricePerKg: 20 },
        { id: 'grey', kind: 'resin', name: 'Standard Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 },
        { id: 'tank', kind: 'part', name: 'Tank', printType: 'resin', price: 20, lifespan: 50, lifespanUnit: 'plates' },
      ])
      const otherRepository = await seed.scoped(other.id)
      await otherRepository.changeInventory('printers', () => [{ id: 'x1', name: 'Other printer', printType: 'filament' }])
      const issue = (id: string, token: string, scope: ApiTokenScope, createdBy: string) => ({
        id,
        name: id,
        scope,
        tokenHash: hashToken(token),
        createdBy,
      })
      await homeRepository.createApiToken(issue('read', readToken, 'read', 'owner'), Date.now(), 20)
      await homeRepository.createApiToken(issue('write', writeToken, 'write', 'helper'), Date.now(), 20)
      await otherRepository.createApiToken(issue('other', otherToken, 'read', 'owner'), Date.now(), 20)
      return { home: home.id, other: other.id }
    })
    // The first test also loads the app and migrates a fresh database, which a busy machine can take past the default.
  }, 30_000)

  afterEach(async () => {
    vi.useRealTimers()
    delete process.env.DATA_DIR
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('lists the printers in use in the token’s own workspace', async () => {
    const response = await printers(readToken)

    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: { data: [{ id: 'mk4', name: 'Prusa MK4', printType: 'filament', buildVolume: { widthMm: 250, depthMm: 210, heightMm: 220 } }] },
    })
  })

  it('shows another workspace’s token only that workspace', async () => {
    const response = await printers(otherToken)

    expect((await response.json()).data.map(({ id }: { id: string }) => id)).toEqual(['x1'])
  })

  it('lists filaments and resins, but not parts', async () => {
    const { listMaterials } = await import('./apiV1')

    const response = await listMaterials({ request: call(readToken, 'http://localhost/api/v1/materials') })

    expect(await response.json()).toEqual({
      data: [
        { id: 'black', kind: 'filament', name: 'PLA Black', colour: { name: 'Black', hex: '#000000' } },
        { id: 'grey', kind: 'resin', name: 'Standard Grey' },
      ],
    })
  })

  it('refuses a call without a token in the error shape', async () => {
    const response = await printers(undefined)

    expect({ status: response.status, scheme: response.headers.get('www-authenticate'), body: await response.json() }).toMatchObject({
      status: 401,
      scheme: 'Bearer',
      body: { error: { code: 'unauthorized' } },
    })
  })

  it('refuses a token no workspace holds', async () => {
    const response = await printers(`stlq_api_${'x'.repeat(43)}`)

    expect(response.status).toBe(401)
  })

  it('refuses a revoked token', async () => {
    await seeded(async (seed) => (await seed.scoped(workspaces.home)).revokeApiToken('read'))

    const response = await printers(readToken)

    expect(response.status).toBe(401)
  })

  it('refuses a token once its creator is no longer an admin of the workspace', async () => {
    await seeded(async (seed) => (await seed.scoped(workspaces.home)).setWorkspaceMemberRole('helper', 'member'))

    const response = await printers(writeToken)

    expect(response.status).toBe(401)
  })

  it('refuses a token whose creator holds a workspace role this release does not know', async () => {
    const { and, eq } = await import('drizzle-orm')
    const { member } = await import('../db/schema')
    await seeded(async (seed) => {
      await seed.database
        .update(member)
        .set({ role: 'auditor' as 'member' })
        .where(and(eq(member.organizationId, workspaces.home), eq(member.userId, 'helper')))
        .run()
    })

    const response = await printers(writeToken)

    expect(response.status).toBe(401)
  })

  it('refuses a read-only token on a write endpoint', async () => {
    const { apiRoute } = await import('./api')
    const write = apiRoute('POST /api/v1/example', 'write', async () => new Response(null, { status: 204 }))

    const [readOnly, readWrite] = await Promise.all([
      write({ request: call(readToken, 'http://localhost/api/v1/example', 'POST') }),
      write({ request: call(writeToken, 'http://localhost/api/v1/example', 'POST') }),
    ])

    expect({ readOnly: readOnly.status, code: (await readOnly.json()).error.code, readWrite: readWrite.status }).toEqual({
      readOnly: 403,
      code: 'forbidden',
      readWrite: 204,
    })
  })

  it('limits each token to 120 calls a minute, and logs each refusal without the token', async () => {
    const { logger } = await import('./logger')
    const warn = vi.spyOn(logger, 'warn')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-19T12:00:00Z') })
    for (let sent = 0; sent < 120; sent++) expect((await printers(readToken)).status).toBe(200)

    const limited = await printers(readToken)
    const otherTokenStillServed = await printers(writeToken)

    expect({
      status: limited.status,
      retryAfter: limited.headers.get('retry-after'),
      code: (await limited.json()).error.code,
      other: otherTokenStillServed.status,
    }).toEqual({ status: 429, retryAfter: '60', code: 'rate_limited', other: 200 })
    expect(warn.mock.calls.filter(([fields]) => (fields as { event?: string }).event === 'api_rate_limited')).toEqual([
      [{ event: 'api_rate_limited' }, 'API token rate limited'],
    ])
  })

  it('counts each call by its documented route and status alone', async () => {
    const { app } = await import('./app')
    const capture = vi.spyOn((await app()).telemetry, 'capture')
    const { apiRoute } = await import('./api')
    const write = apiRoute('POST /api/v1/example', 'write', async () => new Response(null, { status: 204 }))

    await printers(readToken)
    await write({ request: call(readToken, 'http://localhost/api/v1/example', 'POST') })
    await printers(undefined)

    expect(capture.mock.calls.filter(([, event]) => event === 'api_request_completed')).toEqual([
      ['owner', 'api_request_completed', { endpoint: 'GET /api/v1/printers', status: 200, workspace_id: workspaces.home }],
      ['owner', 'api_request_completed', { endpoint: 'POST /api/v1/example', status: 403, workspace_id: workspaces.home }],
    ])
  })

  it('records when a token was last used', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-19T12:00:00Z') })

    await printers(readToken)

    const tokens = await seeded(async (seed) => (await seed.scoped(workspaces.home)).listApiTokens())
    expect(tokens.find(({ id }) => id === 'read')?.lastUsedAt).toBe(Date.parse('2026-12-19T12:00:00Z'))
  })

  it('authenticates a token whose stored scope this release does not know as nothing, and records no use of it', async () => {
    const { apiTokens } = await import('../db/schema')
    const { eq } = await import('drizzle-orm')
    await seeded(async (seed) => {
      // A scope a later release added, or a row edited by hand, which this release must not read as read.
      await seed.database
        .update(apiTokens)
        .set({ scope: 'admin' as ApiTokenScope })
        .where(eq(apiTokens.id, 'read'))
        .run()
    })

    const response = await printers(readToken)

    const tokens = await seeded(async (seed) => (await seed.scoped(workspaces.home)).listApiTokens())
    expect({ status: response.status, lastUsedAt: tokens.find(({ id }) => id === 'read')?.lastUsedAt }).toEqual({
      status: 401,
      lastUsedAt: undefined,
    })
  })

  it('answers an error the service throws in the error shape', async () => {
    const { apiRoute } = await import('./api')
    const missing = apiRoute('GET /api/v1/example', 'read', async () => {
      throw new Response('request not found', { status: 404 })
    })

    const response = await missing({ request: call(readToken, 'http://localhost/api/v1/example') })

    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 404,
      body: { error: { code: 'not_found', message: 'request not found' } },
    })
  })

  it('answers an unknown v1 path in the error shape', async () => {
    const { apiNotFound } = await import('./apiV1')

    const response = await apiNotFound({ request: call(readToken, 'http://localhost/api/v1/nothing') })

    expect({ status: response.status, code: (await response.json()).error.code }).toEqual({ status: 404, code: 'not_found' })
  })

  it('takes the Bearer scheme in any case', async () => {
    const { listPrinters } = await import('./apiV1')

    const response = await listPrinters({
      request: new Request('http://localhost/api/v1/printers', { headers: { authorization: `bearer ${readToken}` } }),
    })

    expect(response.status).toBe(200)
  })

  it('answers a method an endpoint does not take in the error shape, not with the app’s page', async () => {
    const { Route } = await import('../routes/api/v1/printers')
    const handlers = (Route.options.server as unknown as { handlers: Record<string, (context: { request: Request }) => Promise<Response>> })
      .handlers

    const response = await handlers.POST!({ request: call(writeToken, 'http://localhost/api/v1/printers', 'POST') })

    expect({ status: response.status, allow: response.headers.get('allow'), code: (await response.json()).error.code }).toEqual({
      status: 405,
      allow: 'GET',
      code: 'method_not_allowed',
    })
  })
})
