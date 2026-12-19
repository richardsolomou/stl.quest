import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boxStl } from '../../e2e/fixtures/stl'
import type { ApiTokenScope } from '../core/apiTokens'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, PRICE_CALCULATOR_SETTING } from '../core/priceCalculator'
import { apiQuoteSchema, apiRequestPageSchema, apiRequestSchema } from './apiSchemas'

const readToken = `stlq_api_${'r'.repeat(43)}`
const writeToken = `stlq_api_${'w'.repeat(43)}`
const otherToken = `stlq_api_${'o'.repeat(43)}`
const contact = { kind: 'contact', name: 'Ada Lovelace', email: 'Ada@Example.com' }
let temporary: string
let workspaces: { home: string; other: string }

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>

/** The route module and parameters a v1 path dispatches to, as the router would pick them. */
async function route(pathname: string) {
  const routes: [RegExp, () => Promise<{ Route: unknown }>][] = [
    [/^\/api\/v1\/requests$/, () => import('../routes/api/v1/requests')],
    [/^\/api\/v1\/requests\/(?<id>[^/]+)$/, () => import('../routes/api/v1/requests.$id')],
    [/^\/api\/v1\/requests\/(?<id>[^/]+)\/(?<action>[^/]+)$/, () => import('../routes/api/v1/requests.$id.$action')],
    [/^\/api\/v1\/quotes$/, () => import('../routes/api/v1/quotes')],
    [/^\/api\/v1\/openapi\.json$/, () => import('../routes/api/v1/openapi[.]json')],
  ]
  for (const [pattern, load] of routes) {
    const match = pattern.exec(pathname)
    if (!match) continue
    const { Route } = await load()
    const { handlers } = (Route as { options: { server: { handlers: Record<string, Handler> } } }).options.server
    return {
      handlers,
      params: Object.fromEntries(Object.entries(match.groups ?? {}).map(([key, value]) => [key, decodeURIComponent(value)])),
    }
  }
  throw new Error(`no route for ${pathname}`)
}

async function call(token: string | undefined, method: string, target: string, body?: unknown) {
  const url = new URL(target, 'http://localhost')
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
  let payload: BodyInit | undefined
  if (body instanceof FormData) payload = body
  else if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const { handlers, params } = await route(url.pathname)
  const response = await handlers[method]!({ request: new Request(url, { method, headers, body: payload }), params })
  return { status: response.status, headers: response.headers, body: response.status === 204 ? undefined : await response.json() }
}

const link = (fields: Record<string, unknown> = {}) => ({
  name: 'Bracket',
  quantity: 2,
  sourceUrl: 'https://example.com/models/bracket',
  printType: 'filament',
  requester: contact,
  ...fields,
})

function modelForm(field: string, fields: Record<string, unknown>, file = new File([boxStl('bracket', 20, 20, 10)], 'bracket.stl')) {
  const form = new FormData()
  form.set('file', file)
  form.set(field, JSON.stringify(fields))
  return form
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

async function context() {
  const { app, hashToken } = await import('./app')
  return (await (await app()).apiWorkspace(hashToken(writeToken)))!
}

// Each test starts the whole application, and the model tests also warm up the mesh pipeline.
describe('API v1 requests and quotes', { timeout: 30_000 }, () => {
  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-api-requests-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { user } = await import('../db/schema')
    const { hashToken } = await import('./app')
    workspaces = await seeded(async (seed) => {
      const now = new Date()
      for (const id of ['owner', 'helper', 'stranger'])
        await seed.database
          .insert(user)
          .values({
            id,
            name: `${id} name`,
            email: `${id}@example.com`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
            role: 'requester',
          })
          .run()
      const home = await seed.createWorkspace({ id: 'owner' }, 'Home')
      const other = await seed.createWorkspace({ id: 'stranger' }, 'Other')
      const homeRepository = await seed.scoped(home.id)
      await homeRepository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
      await homeRepository.addWorkspaceMember('helper', 'member')
      // Its running costs make the printer a quote is priced on show in the price.
      await homeRepository.changeInventory('printers', () => [
        { id: 'mk4', name: 'Prusa MK4', printType: 'filament', purchasePrice: 900, lifespanHours: 2000, powerWatts: 150 },
      ])
      await homeRepository.changeInventory('consumables', () => [
        { id: 'black', kind: 'filament', name: 'PLA Black', pricePerKg: 20 },
        { id: 'grey', kind: 'resin', name: 'Standard Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 },
      ])
      const issue = (id: string, token: string, scope: ApiTokenScope, createdBy: string) => ({
        id,
        name: id,
        scope,
        tokenHash: hashToken(token),
        createdBy,
      })
      await homeRepository.createApiToken(issue('read', readToken, 'read', 'owner'), Date.now(), 20)
      await homeRepository.createApiToken(issue('write', writeToken, 'write', 'owner'), Date.now(), 20)
      await (await seed.scoped(other.id)).createApiToken(issue('other', otherToken, 'write', 'stranger'), Date.now(), 20)
      return { home: home.id, other: other.id }
    })
  })

  afterEach(async () => {
    delete process.env.DATA_DIR
    await (await import('./app')).resetApp()
    const { vi } = await import('vitest')
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('creates a request from a link, shows it on the board, moves a copy, and reads the new stage back', async () => {
    const created = await call(writeToken, 'POST', '/api/v1/requests', link())

    expect(created).toMatchObject({
      status: 201,
      body: {
        name: 'Bracket',
        quantity: 2,
        hasModel: false,
        printType: 'filament',
        requester: { kind: 'contact', name: 'Ada Lovelace', email: 'ada@example.com' },
        tag: expect.stringMatching(/^SQ-\d+$/),
        stages: { todo: 2, up_next: 0, in_progress: 0, post_processing: 0, done: 0 },
        archivedAt: null,
      },
    })
    const id = created.body.id as string
    expect(created.headers.get('location')).toBe(`/api/v1/requests/${id}`)
    apiRequestSchema.parse(created.body)
    const board = await (await context()).service.listRequests((await context()).identity)
    expect(board.requests.find((request) => request.id === id)?.counts).toMatchObject({ todo: 2 })

    const moved = await call(writeToken, 'POST', `/api/v1/requests/${id}/copies:move`, { from: 'todo', to: 'up_next', count: 1 })
    const read = await call(readToken, 'GET', `/api/v1/requests/${id}`)

    expect(moved.status).toBe(200)
    expect(read.body.stages).toEqual({ todo: 1, up_next: 1, in_progress: 0, post_processing: 0, done: 0 })
    expect(read.body).toEqual(moved.body)
  })

  it('makes a request for a workspace member', async () => {
    const created = await call(writeToken, 'POST', '/api/v1/requests', link({ requester: { kind: 'member', id: 'helper' } }))

    expect(created.body.requester).toEqual({ kind: 'member', id: 'helper', name: 'helper name' })
  })

  it('refuses a member of another workspace as the requester', async () => {
    const created = await call(writeToken, 'POST', '/api/v1/requests', link({ requester: { kind: 'member', id: 'stranger' } }))

    expect({ status: created.status, code: created.body.error.code }).toEqual({ status: 404, code: 'not_found' })
  })

  it('needs a requester, so the token’s creator never becomes one by default', async () => {
    const { requester: _, ...withoutRequester } = link()

    const created = await call(writeToken, 'POST', '/api/v1/requests', withoutRequester)

    expect(created).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_request', message: expect.stringContaining('requester') } },
    })
  })

  it('stores the material chosen, and refuses one of another print type', async () => {
    const chosen = await call(writeToken, 'POST', '/api/v1/requests', link({ materialId: 'black' }))
    const wrongKind = await call(writeToken, 'POST', '/api/v1/requests', link({ materialId: 'grey' }))

    expect({ material: chosen.body.material, status: wrongKind.status, code: wrongKind.body.error.code }).toEqual({
      material: { id: 'black' },
      status: 400,
      code: 'invalid_request',
    })
  })

  it('refuses a read-only token on every endpoint that changes things', async () => {
    const id = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id

    const create = await call(readToken, 'POST', '/api/v1/requests', link())
    const move = await call(readToken, 'POST', `/api/v1/requests/${id}/copies:move`, { from: 'todo', to: 'up_next', count: 1 })

    expect([create.status, create.body.error.code, move.status, move.body.error.code]).toEqual([403, 'forbidden', 403, 'forbidden'])
  })

  it('answers another workspace’s request as one that does not exist', async () => {
    const id = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id

    const read = await call(otherToken, 'GET', `/api/v1/requests/${id}`)
    const move = await call(otherToken, 'POST', `/api/v1/requests/${id}/copies:move`, { from: 'todo', to: 'up_next', count: 1 })
    const quote = await call(otherToken, 'POST', '/api/v1/quotes', { requestId: id })
    const listed = await call(otherToken, 'GET', '/api/v1/requests')

    expect([read.status, move.status, quote.status, listed.body.total]).toEqual([404, 404, 404, 0])
  })

  it('pages requests newest first, filtered by stage and by archive', async () => {
    const ids: string[] = []
    for (const name of ['First', 'Second', 'Third']) ids.push((await call(writeToken, 'POST', '/api/v1/requests', link({ name }))).body.id)
    await call(writeToken, 'POST', `/api/v1/requests/${ids[0]}/copies:move`, { from: 'todo', to: 'in_progress', count: 1 })
    await seeded(async (seed) => (await seed.scoped(workspaces.home)).setRequestsArchived([ids[1]!], Date.now()))

    const first = await call(readToken, 'GET', '/api/v1/requests?limit=1')
    const second = await call(readToken, 'GET', '/api/v1/requests?limit=1&offset=1')
    const printing = await call(readToken, 'GET', '/api/v1/requests?stage=in_progress')
    const archived = await call(readToken, 'GET', '/api/v1/requests?archived=true')

    apiRequestPageSchema.parse(first.body)
    const names = (page: { body: { data: { name: string }[] } }) => page.body.data.map(({ name }) => name)
    expect({
      first: [names(first), first.body.total],
      second: names(second),
      printing: names(printing),
      archived: [names(archived), typeof archived.body.data[0].archivedAt],
    }).toEqual({ first: [['Third'], 2], second: ['First'], printing: ['First'], archived: [['Second'], 'string'] })
  })

  it('refuses a page size past the limit and a stage that does not exist', async () => {
    const tooMany = await call(readToken, 'GET', '/api/v1/requests?limit=101')
    const unknownStage = await call(readToken, 'GET', '/api/v1/requests?stage=shipped')

    expect([tooMany.status, tooMany.body.error.code, unknownStage.status]).toEqual([400, 'invalid_request', 400])
  })

  it('refuses a body that is neither JSON nor multipart', async () => {
    const { handlers } = await route('/api/v1/requests')

    const response = await handlers.POST!({
      request: new Request('http://localhost/api/v1/requests', {
        method: 'POST',
        headers: { authorization: `Bearer ${writeToken}`, 'content-type': 'text/plain' },
        body: 'Bracket',
      }),
      params: {},
    })

    expect({ status: response.status, code: (await response.json()).error.code }).toEqual({ status: 415, code: 'unsupported_media_type' })
  })

  it('refuses a move of more copies than the stage holds', async () => {
    const id = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id

    const move = await call(writeToken, 'POST', `/api/v1/requests/${id}/copies:move`, { from: 'todo', to: 'done', count: 3 })

    expect(move.status).toBeGreaterThanOrEqual(400)
    expect(move.status).toBeLessThan(500)
    expect((await call(readToken, 'GET', `/api/v1/requests/${id}`)).body.stages.todo).toBe(2)
  })

  it('answers an action a request does not have as a path that does not exist', async () => {
    const id = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id

    const response = await call(writeToken, 'POST', `/api/v1/requests/${id}/copies:delete`, { from: 'todo', to: 'done', count: 1 })

    expect({ status: response.status, code: response.body.error.code }).toEqual({ status: 404, code: 'not_found' })
  })

  it('creates a request with its model through the browser upload path, and measures the model', async () => {
    const created = await call(
      writeToken,
      'POST',
      '/api/v1/requests',
      modelForm('request', { ...link(), sourceUrl: undefined, materialId: 'black' }),
    )
    await (await context()).assetQueue.idle()
    const read = await call(readToken, 'GET', `/api/v1/requests/${created.body.id}`)

    expect(created).toMatchObject({
      status: 201,
      body: { name: 'Bracket', hasModel: true, material: { id: 'black' }, requester: { kind: 'contact', email: 'ada@example.com' } },
    })
    expect(read.body.estimate).toMatchObject({ materialUnit: 'g', material: expect.any(Number), printMinutes: expect.any(Number) })
  })

  it('refuses a model in a format the app does not take', async () => {
    const created = await call(
      writeToken,
      'POST',
      '/api/v1/requests',
      modelForm('request', link(), new File(['not a model'], 'bracket.txt')),
    )

    expect({ status: created.status, code: created.body.error.code }).toEqual({ status: 415, code: 'unsupported_media_type' })
    expect((await call(readToken, 'GET', '/api/v1/requests')).body.total).toBe(0)
  })

  it('refuses a multipart body whose model is over the limit before it is all read', async () => {
    const { apiModelUpload } = await import('./api')
    const { apiModelRequestInputSchema } = await import('./apiSchemas')
    // Encoded first, as a body arrives from the network: a FormData body's own encoder errors once it is cancelled.
    const encoded = new Response(modelForm('request', link(), new File([new Uint8Array(2 * 1024 * 1024)], 'big.stl')))
    const request = new Request('http://localhost/api/v1/requests', {
      method: 'POST',
      headers: { 'content-type': encoded.headers.get('content-type')! },
      body: await encoded.blob(),
    })

    const refusal = await apiModelUpload(request, 'request', apiModelRequestInputSchema, 1024).catch((error: unknown) => error)

    expect(refusal).toBeInstanceOf(Response)
    expect((refusal as Response).status).toBe(413)
  })

  it('refuses a quote until the workspace saves its pricing', async () => {
    const quote = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }))

    expect({ status: quote.status, code: quote.body.error.code }).toEqual({ status: 409, code: 'conflict' })
  })

  it('prices a model without creating a request, for a read-only token too', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )

    const quote = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament', quantity: 3 }))

    expect(quote).toMatchObject({
      status: 200,
      body: { currency: DEFAULT_PRICE_CALCULATOR_SETTINGS.currency, printType: 'filament', quantity: 3, material: { id: 'black' } },
    })
    apiQuoteSchema.parse(quote.body)
    expect(quote.body.total.price).toBeCloseTo(quote.body.perCopy.price * 3, 1)
    expect((await call(readToken, 'GET', '/api/v1/requests')).body.total).toBe(0)
  })

  it('prices an existing request as its estimate stands, and refuses one without an estimate', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )
    const linked = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id
    const modelled = (await call(writeToken, 'POST', '/api/v1/requests', modelForm('request', { ...link(), quantity: 3 }))).body.id
    await (await context()).assetQueue.idle()

    const unpriced = await call(readToken, 'POST', '/api/v1/quotes', { requestId: linked })
    const priced = await call(readToken, 'POST', '/api/v1/quotes', { requestId: modelled })
    const model = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament', quantity: 3 }))

    expect({ status: unpriced.status, code: unpriced.body.error.code }).toEqual({ status: 422, code: 'unprocessable' })
    expect(priced).toMatchObject({ status: 200, body: { quantity: 3, printType: 'filament', printer: { id: 'mk4' } } })
    expect(model.body.printer).toEqual({ id: 'mk4' })
    expect(priced.body.total).toEqual(model.body.total)
  })

  it('refuses a model it cannot read', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )

    const quote = await call(
      readToken,
      'POST',
      '/api/v1/quotes',
      modelForm('quote', { printType: 'filament' }, new File(['solid nothing\nendsolid nothing\n'], 'empty.stl')),
    )

    expect({ status: quote.status, code: quote.body.error.code }).toEqual({ status: 422, code: 'unprocessable' })
  })

  it('serves a valid OpenAPI 3.1 document of every endpoint without a token', async () => {
    const { Validator } = await import('@seriousme/openapi-schema-validator')

    const document = await call(undefined, 'GET', '/api/v1/openapi.json')
    const result = await new Validator().validate(document.body)

    expect({ status: document.status, version: document.body.openapi, valid: result.valid, errors: result.errors }).toEqual({
      status: 200,
      version: '3.1.0',
      valid: true,
      errors: undefined,
    })
    const operations = Object.entries(document.body.paths as Record<string, Record<string, unknown>>).flatMap(([pathname, methods]) =>
      Object.keys(methods).map((method) => `${method.toUpperCase()} ${pathname}`),
    )
    expect(operations.sort()).toEqual(
      [
        'GET /api/v1/materials',
        'GET /api/v1/openapi.json',
        'GET /api/v1/printers',
        'GET /api/v1/requests',
        'GET /api/v1/requests/{id}',
        'POST /api/v1/quotes',
        'POST /api/v1/requests',
        'POST /api/v1/requests/{id}/copies:move',
      ].sort(),
    )
    const routeFiles = (await fs.promises.readdir(path.join(import.meta.dirname, '../routes/api/v1'))).filter((file) => file !== '$.ts')
    const documented = new Set(Object.keys(document.body.paths))
    expect(
      routeFiles
        .map((file) =>
          `/api/v1/${file.replace(/\.ts$/, '').replaceAll('[.]', '\u0000').replaceAll('.', '/').replaceAll('\u0000', '.')}`
            .replace('$id', '{id}')
            .replace('$action', 'copies:move'),
        )
        .filter((pathname) => !documented.has(pathname)),
    ).toEqual([])
  })
})
