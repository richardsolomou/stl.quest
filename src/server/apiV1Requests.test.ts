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
    [/^\/api\/v1\/printers$/, () => import('../routes/api/v1/printers')],
    [/^\/api\/v1\/materials$/, () => import('../routes/api/v1/materials')],
    [/^\/api\/v1\/estimate-jobs$/, () => import('../routes/api/v1/estimate-jobs')],
    [/^\/api\/v1\/estimate-jobs\/(?<id>[^/]+)\/(?<action>[^/]+)$/, () => import('../routes/api/v1/estimate-jobs.$id.$action')],
    [/^\/api\/mcp$/, () => import('../routes/api/mcp')],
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

/** An MCP client from the official SDK, talking to the /api/mcp route as an agent would over HTTP. */
async function mcpClient(token: string) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const { handlers } = await route('/api/mcp')
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => await handlers[init?.method ?? 'GET']!({ request: new Request(input, init), params: {} }),
  })
  const client = new Client({ name: 'stl-quest-test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

/** A tool's error, in the API's error shape. */
function toolError(result: Record<string, unknown>) {
  expect(result.isError).toBe(true)
  return JSON.parse((result.content as [{ text: string }])[0].text) as { error: { code: string; message: string } }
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
  const { app } = await import('./app')
  return (await (await app()).apiWorkspace(writeToken))!
}

const MB = 1024 * 1024

/**
 * Points the temp folder at an empty one on a disk of `totalBytes`, as `statfs` reports it: what is written into the
 * folder takes from its room. Other folders report as they are.
 */
async function tempDisk(totalBytes: number) {
  const { vi } = await import('vitest')
  const folder = path.join(temporary, 'tmp')
  await fs.promises.mkdir(folder, { recursive: true })
  process.env.TMPDIR = folder
  const written = async () => {
    const files = (await fs.promises.readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
    const sizes = await Promise.all(files.map(async (file) => (await fs.promises.stat(path.join(file.parentPath, file.name))).size))
    return sizes.reduce((total, size) => total + size, 0)
  }
  const statfs = fs.promises.statfs.bind(fs.promises)
  vi.spyOn(fs.promises, 'statfs').mockImplementation((async (target: string, options?: { bigint?: boolean }) =>
    path.resolve(target) === folder
      ? {
          ...(await statfs(folder, { bigint: true })),
          blocks: BigInt(totalBytes),
          bavail: BigInt(totalBytes - (await written())),
          bsize: 1n,
        }
      : await statfs(target, options as { bigint: true })) as typeof fs.promises.statfs)
  return { entries: async () => await fs.promises.readdir(folder) }
}

/** A multipart model body of about `bytes`, with the content type that names its boundary. */
async function modelBody(bytes: number) {
  const encoded = new Response(modelForm('request', link(), new File([new Uint8Array(bytes)], 'part.stl')))
  return { type: encoded.headers.get('content-type')!, body: new Uint8Array(await encoded.arrayBuffer()) }
}

/** Receives a model straight through `withApiModelUpload`, answering what `work` does or the refusal's status. */
async function receiveModel(
  { type, body }: { type: string; body: ReadableStream<Uint8Array> | Uint8Array },
  options: { length?: number; work?: (file: { size: number }) => Promise<unknown> } = {},
) {
  const { withApiModelUpload } = await import('./api')
  const { apiModelRequestInputSchema } = await import('./apiSchemas')
  return await withApiModelUpload(
    new Request('http://localhost/api/v1/requests', {
      method: 'POST',
      headers: { 'content-type': type, ...(options.length !== undefined && { 'content-length': String(options.length) }) },
      body,
      duplex: 'half',
    } as RequestInit),
    'request',
    apiModelRequestInputSchema,
    1024 * MB,
    async ({ file }) => await (options.work ?? (async ({ size }) => size))(file),
  ).catch((error: unknown) => (error as Response).status)
}

/** A body sent in 64 KB chunks with no length declared, as a streamed upload arrives. */
const chunked = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 64 * 1024) controller.enqueue(bytes.subarray(at, at + 64 * 1024))
      controller.close()
    },
  })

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
    delete process.env.TMPDIR
    await (await import('./app')).resetApp()
    const { vi } = await import('vitest')
    vi.restoreAllMocks()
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

  it('keeps the cover picture the link’s site gives', async () => {
    const { vi } = await import('vitest')
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { print: { image: { filePath: 'media/a/cover.jpg' } } } })),
    )
    try {
      const created = await call(writeToken, 'POST', '/api/v1/requests', link({ sourceUrl: 'https://www.printables.com/model/1-bracket' }))

      const stored = await seeded(async (seed) => (await seed.scoped(workspaces.home)).getRequest(created.body.id))
      expect(stored?.sourceImageUrl).toBe('https://media.printables.com/media/a/cover.jpg')
    } finally {
      vi.unstubAllGlobals()
    }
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

  it('reads, moves, and prices one request without loading the rest of the board', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )
    const id = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id as string
    const archived = (await call(writeToken, 'POST', '/api/v1/requests', link({ name: 'Archived' }))).body.id as string
    await seeded(async (seed) => (await seed.scoped(workspaces.home)).setRequestsArchived([archived], Date.now()))
    const { vi } = await import('vitest')
    const { DrizzleRepository } = await import('../db/repository')
    const boardReads = [vi.spyOn(DrizzleRepository.prototype, 'queryRequests'), vi.spyOn(DrizzleRepository.prototype, 'listRequests')]

    const read = await call(readToken, 'GET', `/api/v1/requests/${id}`)
    const readArchived = await call(readToken, 'GET', `/api/v1/requests/${archived}`)
    const moved = await call(writeToken, 'POST', `/api/v1/requests/${id}/copies:move`, { from: 'todo', to: 'up_next', count: 1 })
    const quoted = await call(readToken, 'POST', '/api/v1/quotes', { requestId: id })
    const loaded = boardReads.reduce((calls, spy) => calls + spy.mock.calls.length, 0)
    for (const spy of boardReads) spy.mockRestore()

    expect({ statuses: [read.status, readArchived.status, moved.status, quoted.status], loaded }).toEqual({
      statuses: [200, 200, 200, 422],
      loaded: 0,
    })
    // Each reads as the board lists it.
    const board = async (archive: boolean) =>
      (await call(readToken, 'GET', `/api/v1/requests${archive ? '?archived=true' : ''}`)).body.data as { id: string }[]
    expect([readArchived.body, moved.body]).toEqual([
      (await board(true)).find((request) => request.id === archived),
      (await board(false)).find((request) => request.id === id),
    ])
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

  it('refuses a JSON body over 64 KB before it parses it', async () => {
    const created = await call(writeToken, 'POST', '/api/v1/requests', link({ notes: 'x'.repeat(65 * 1024) }))

    expect({ status: created.status, code: created.body.error.code }).toEqual({ status: 413, code: 'payload_too_large' })
  })

  it('refuses a move of more copies than the stage holds', async () => {
    const id = (await call(writeToken, 'POST', '/api/v1/requests', link())).body.id

    const move = await call(writeToken, 'POST', `/api/v1/requests/${id}/copies:move`, { from: 'todo', to: 'done', count: 3 })

    expect({ status: move.status, code: move.body.error.code }).toEqual({ status: 409, code: 'conflict' })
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

  it('refuses a model part that is missing or empty', async () => {
    const withoutModel = new FormData()
    withoutModel.set('request', JSON.stringify(link()))

    const missing = await call(writeToken, 'POST', '/api/v1/requests', withoutModel)
    const empty = await call(writeToken, 'POST', '/api/v1/requests', modelForm('request', link(), new File([], 'bracket.stl')))

    expect([missing.status, empty.status, empty.body.error.message]).toEqual([400, 400, expect.stringContaining('part named file')])
    expect((await call(readToken, 'GET', '/api/v1/requests')).body.total).toBe(0)
  })

  it('refuses a model over the limit, whether its size is declared or found as it streams, before it reaches the handler', async () => {
    const { withApiModelUpload } = await import('./api')
    const { apiModelRequestInputSchema } = await import('./apiSchemas')
    const encoded = new Response(modelForm('request', link(), new File([new Uint8Array(2 * 1024 * 1024)], 'big.stl')))
    const type = encoded.headers.get('content-type')!
    const bytes = new Uint8Array(await encoded.arrayBuffer())
    // A small body that declares a large one is refused on its word, before any of it is read.
    const small = new Response(modelForm('request', link()))
    const declared = new Request('http://localhost/api/v1/requests', {
      method: 'POST',
      headers: { 'content-type': small.headers.get('content-type')!, 'content-length': String(bytes.length) },
      body: await small.arrayBuffer(),
    })
    // Sent in chunks with no length declared, as a chunked upload arrives.
    const streamed = new Request('http://localhost/api/v1/requests', {
      method: 'POST',
      headers: { 'content-type': type },
      body: new ReadableStream({
        start(controller) {
          for (let at = 0; at < bytes.length; at += 64 * 1024) controller.enqueue(bytes.subarray(at, at + 64 * 1024))
          controller.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)
    let handled = 0
    const receive = (request: Request) =>
      withApiModelUpload(request, 'request', apiModelRequestInputSchema, 1024 * 1024 + 1, async () => handled++).catch(
        (error: unknown) => (error as Response).status,
      )

    expect([await receive(declared), await receive(streamed), handled]).toEqual([413, 413, 0])
  })

  it('refuses a model the temp folder has no room for before it reads or writes any of it', async () => {
    // The 256 MB tmpfs the container ships with keeps a margin of a twentieth, so a 250 MB body does not fit.
    const temp = await tempDisk(256 * MB)
    const encoded = new Response(modelForm('request', link()))
    let read = false
    const { handlers } = await route('/api/v1/requests')

    const response = await handlers.POST!({
      request: new Request('http://localhost/api/v1/requests', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${writeToken}`,
          'content-type': encoded.headers.get('content-type')!,
          'content-length': String(250 * MB),
        },
        body: new ReadableStream({ pull: () => void (read = true) }, { highWaterMark: 0 }),
        duplex: 'half',
      } as RequestInit),
      params: {},
    })

    expect({ status: response.status, body: await response.json(), read, written: await temp.entries() }).toEqual({
      status: 413,
      body: { error: { code: 'payload_too_large', message: 'not enough free disk space for this upload' } },
      read: false,
      written: [],
    })
  })

  it('takes models into the 256 MB temp folder the container ships with, with or without a declared length', async () => {
    await tempDisk(256 * MB)
    const model = await modelBody(2 * MB)

    const declared = await receiveModel(model, { length: model.body.length })
    const streamed = await receiveModel({ type: model.type, body: chunked(model.body) })

    expect([declared, streamed]).toEqual([2 * MB, 2 * MB])
  })

  it('refuses a body of no declared length once it outgrows the room it holds, and leaves nothing behind', async () => {
    const temp = await tempDisk(3 * MB)
    const model = await modelBody(4 * MB)

    const streamed = await receiveModel({ type: model.type, body: chunked(model.body) })

    expect({ streamed, written: await temp.entries() }).toEqual({ streamed: 507, written: [] })
  })

  it('counts the models still arriving against the temp folder’s room, so two that each fit alone cannot fill it together', async () => {
    // Room for one 2 MB model next to the folder's margin, but not for two.
    const temp = await tempDisk(3 * MB)
    const model = await modelBody(2 * MB)
    const whole = () => new ReadableStream<Uint8Array>({ start: (controller) => (controller.enqueue(model.body), controller.close()) })
    let sender!: ReadableStreamDefaultController<Uint8Array>
    const first = receiveModel(
      { type: model.type, body: new ReadableStream({ start: (controller) => void (sender = controller) }) },
      { length: model.body.length },
    )
    const { vi } = await import('vitest')
    await vi.waitFor(async () => expect(await temp.entries()).toHaveLength(1))

    const second = await receiveModel({ type: model.type, body: whole() }, { length: model.body.length })
    sender.enqueue(model.body)
    sender.close()

    expect({
      second,
      first: await first,
      afterwards: await receiveModel({ type: model.type, body: whole() }, { length: model.body.length }),
    }).toEqual({
      second: 507,
      first: 2 * MB,
      afterwards: 2 * MB,
    })
  })

  it('stops holding room for a model’s bytes once they are on disk, so a model still being handled is not counted twice', async () => {
    // Room for two 2 MB models next to the folder's margin, only if the first one's bytes count once.
    await tempDisk(5 * MB)
    const model = await modelBody(2 * MB)
    let handled!: () => void
    let handling!: () => void
    const started = new Promise<void>((resolve) => (handling = resolve))
    const first = receiveModel(model, {
      length: model.body.length,
      work: async () => {
        handling()
        await new Promise<void>((resolve) => (handled = resolve))
        return 'first'
      },
    })
    await started

    const second = await receiveModel(model, { length: model.body.length, work: async () => 'second' })
    handled()

    expect([await first, second]).toEqual(['first', 'second'])
  })

  it('takes a model of exactly the limit, and refuses one a byte over it', async () => {
    const { withApiModelUpload } = await import('./api')
    const { apiModelRequestInputSchema } = await import('./apiSchemas')
    const limit = 1024 * 1024
    const receive = async (size: number) =>
      await withApiModelUpload(
        new Request('http://localhost/api/v1/requests', {
          method: 'POST',
          body: modelForm('request', link(), new File([new Uint8Array(size)], 'part.stl')),
        }),
        'request',
        apiModelRequestInputSchema,
        limit,
        async ({ file }) => file.size,
      ).catch((error: unknown) => (error as Response).status)

    expect([await receive(limit), await receive(limit + 1)]).toEqual([limit, 413])
  })

  it('refuses a body that stops arriving, and frees its upload slot', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )
    const { vi } = await import('vitest')
    const { handlers } = await route('/api/v1/quotes')
    const encoded = new Response(modelForm('quote', { printType: 'filament' }))
    const prefix = new Uint8Array(await encoded.arrayBuffer()).subarray(0, 100)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const stalled = handlers.POST!({
        request: new Request('http://localhost/api/v1/quotes', {
          method: 'POST',
          headers: { authorization: `Bearer ${readToken}`, 'content-type': encoded.headers.get('content-type')! },
          body: new ReadableStream({ start: (controller) => controller.enqueue(prefix) }),
          duplex: 'half',
        } as RequestInit),
        params: {},
      })
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0))
      vi.advanceTimersByTime((await import('./api')).API_BODY_IDLE_MS)
      const response = await stalled

      expect({ status: response.status, message: (await response.json()).error.message }).toEqual({
        status: 400,
        message: expect.stringContaining('stopped arriving'),
      })
    } finally {
      vi.useRealTimers()
    }
    expect((await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }))).status).toBe(200)
  })

  it('refuses a body still arriving after 4 minutes, however steadily it trickles, and frees its room for the next model', async () => {
    // Room for one 2 MB model next to the folder's margin; a body of no declared length holds all of it while it arrives.
    const temp = await tempDisk(3 * MB)
    const model = await modelBody(2 * MB)
    const { vi } = await import('vitest')
    const { API_BODY_IDLE_MS, API_BODY_TOTAL_MS } = await import('./api')
    const { handlers } = await route('/api/v1/requests')
    const processed = async () => {
      for (let tick = 0; tick < 5; tick++) await new Promise((resolve) => setImmediate(resolve))
    }
    let sender!: ReadableStreamDefaultController<Uint8Array>
    let answer: Response | undefined
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      void handlers.POST!({
        request: new Request('http://localhost/api/v1/requests', {
          method: 'POST',
          headers: { authorization: `Bearer ${writeToken}`, 'content-type': model.type },
          body: new ReadableStream<Uint8Array>({ start: (controller) => void (sender = controller) }),
          duplex: 'half',
        } as RequestInit),
        params: {},
      }).then((response) => (answer = response))
      await vi.waitFor(async () => expect(await temp.entries()).toHaveLength(1))
      const starved = await receiveModel(model, { length: model.body.length })

      // A kilobyte just inside the idle limit each time, so only a limit on the whole body can end it.
      const step = API_BODY_IDLE_MS - 1_000
      for (let elapsed = 0, at = 0; elapsed <= API_BODY_TOTAL_MS; elapsed += step, at += 1024) {
        sender.enqueue(model.body.subarray(at, at + 1024))
        await processed()
        vi.advanceTimersByTime(step)
        await processed()
      }
      await vi.waitFor(() => expect(answer).toBeDefined())

      expect({
        starved,
        status: answer!.status,
        message: (await answer!.json()).error.message,
        written: await temp.entries(),
      }).toEqual({ starved: 507, status: 400, message: expect.stringContaining('took longer than 4 minutes'), written: [] })
    } finally {
      vi.useRealTimers()
    }
    expect(await receiveModel(model, { length: model.body.length })).toBe(2 * MB)
  })

  it('takes 2 models at once in a workspace, and answers a third with 429', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )
    const { handlers } = await route('/api/v1/quotes')
    const encoded = new Response(modelForm('quote', { printType: 'filament' }))
    const prefix = new Uint8Array(await encoded.arrayBuffer()).subarray(0, 100)
    const senders: ReadableStreamDefaultController<Uint8Array>[] = []
    const send = () =>
      handlers.POST!({
        request: new Request('http://localhost/api/v1/quotes', {
          method: 'POST',
          headers: { authorization: `Bearer ${readToken}`, 'content-type': encoded.headers.get('content-type')! },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              senders.push(controller)
              controller.enqueue(prefix)
            },
          }),
          duplex: 'half',
        } as RequestInit),
        params: {},
      })
    const arriving = [send(), send()]
    const { vi } = await import('vitest')
    await vi.waitFor(() => expect(senders).toHaveLength(2))

    const third = await send()

    expect({ status: third.status, code: (await third.json()).error.code }).toEqual({ status: 429, code: 'rate_limited' })
    for (const sender of senders.slice(0, 2)) sender.error(new Error('the sender went away'))
    expect((await Promise.all(arriving)).map((response) => response.status)).toEqual([400, 400])
  })

  it('leaves nothing behind when the service refuses a model it was sent, and answers with its reason', async () => {
    const dataDirectory = process.env.DATA_DIR!

    const refused = await call(writeToken, 'POST', '/api/v1/requests', modelForm('request', { ...link(), materialId: 'grey' }))

    expect(refused).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_request', message: 'choose a resin or filament that matches this print’s type' } },
    })
    const left = async (directory: string) =>
      (await fs.promises.readdir(path.join(dataDirectory, directory)).catch(() => [])).filter((name) => !name.startsWith('.'))
    expect({ staged: await left('uploads'), tus: await left('tus') }).toEqual({ staged: [], tus: [] })
    expect([...(await (await context()).repository.activeUploadIds(Date.now()))]).toEqual([])
  })

  it('answers a full disk as too large, with its reason rather than the upload server’s', async () => {
    const instance = await (await import('./app')).app()
    instance.staging.assertCapacity = async () => {
      throw new Response('not enough free disk space for this upload', { status: 507 })
    }

    const created = await call(writeToken, 'POST', '/api/v1/requests', modelForm('request', link()))

    expect(created).toMatchObject({
      status: 413,
      body: { error: { code: 'payload_too_large', message: 'not enough free disk space for this upload' } },
    })
  })

  it('makes a request with its model for a workspace member', async () => {
    const created = await call(
      writeToken,
      'POST',
      '/api/v1/requests',
      modelForm('request', { ...link(), sourceUrl: undefined, requester: { kind: 'member', id: 'helper' } }),
    )

    expect(created).toMatchObject({ status: 201, body: { hasModel: true, requester: { kind: 'member', id: 'helper' } } })
  })

  it('refuses a model while a storage move pauses uploads', async () => {
    const { STORAGE_MIGRATION_SETTING } = await import('./storageMigration')
    // Set once the workspace is running, as a move starts, rather than resumed at startup.
    await (await context()).repository.setSetting(STORAGE_MIGRATION_SETTING, { state: 'running' })

    const created = await call(writeToken, 'POST', '/api/v1/requests', modelForm('request', link()))

    // Refused before the model is stored, with the upload's own reason.
    expect(created).toMatchObject({
      status: 503,
      body: { error: { code: 'unavailable', message: 'storage migration is in progress — uploads are temporarily paused' } },
    })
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

  it('prices a STEP model by tessellating it', async () => {
    await seeded(async (seed) =>
      (await seed.scoped(workspaces.home)).setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS),
    )
    const step = new File([fs.readFileSync(new URL('../../e2e/fixtures/step/cube-with-hole.step', import.meta.url))], 'bracket.step')

    const quote = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }, step))

    expect(quote.status).toBe(200)
    expect(quote.body.total.price).toBeGreaterThan(0)
  })

  it('answers a model over the size its format converts with that size, when it is under the upload limit', async () => {
    const { vi } = await import('vitest')
    const { AssetGenerationQueue, SourceTooLargeError } = await import('./assets/queue')
    const measure = vi
      .spyOn(AssetGenerationQueue.prototype, 'measureModel')
      .mockRejectedValueOnce(new SourceTooLargeError(3 * 1024 * 1024, 1))
    const step = new File([fs.readFileSync(new URL('../../e2e/fixtures/step/cube-with-hole.step', import.meta.url))], 'bracket.step')

    const quote = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }, step))
    measure.mockRestore()

    expect(quote).toMatchObject({
      status: 413,
      body: { error: { code: 'payload_too_large', message: 'models sent through the API can be up to 3 MB' } },
    })
  })

  it('answers a STEP quote that waited too long for the conversion slot as busy, to try again', async () => {
    const { vi } = await import('vitest')
    const { AssetGenerationQueue, TessellationBusyError } = await import('./assets/queue')
    const measure = vi.spyOn(AssetGenerationQueue.prototype, 'measureModel').mockRejectedValueOnce(new TessellationBusyError())
    const step = new File([fs.readFileSync(new URL('../../e2e/fixtures/step/cube-with-hole.step', import.meta.url))], 'bracket.step')

    const quote = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }, step))
    measure.mockRestore()

    expect(quote).toMatchObject({
      status: 429,
      body: { error: { code: 'rate_limited', message: 'other STEP models are converting right now; try again in a minute' } },
    })
  })

  it('answers a quote that waited too long for room in the asset memory budget as busy, to try again', async () => {
    const { vi } = await import('vitest')
    const { AssetGenerationQueue, AssetMemoryBusyError } = await import('./assets/queue')
    const measure = vi.spyOn(AssetGenerationQueue.prototype, 'measureModel').mockRejectedValueOnce(new AssetMemoryBusyError())

    const quote = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }))
    measure.mockRestore()

    expect(quote).toMatchObject({
      status: 429,
      body: { error: { code: 'rate_limited', message: 'other models are being processed right now; try again in a minute' } },
    })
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

  it('prices a model in the material and print type asked for, and refuses a print type the workspace does not offer', async () => {
    await seeded(async (seed) => {
      const home = await seed.scoped(workspaces.home)
      await home.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
      await home.changeInventory('consumables', (items) => [...items, { id: 'white', kind: 'filament', name: 'PLA White', pricePerKg: 60 }])
    })

    const white = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament', materialId: 'white' }))
    const black = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'filament' }))
    const resin = await call(readToken, 'POST', '/api/v1/quotes', modelForm('quote', { printType: 'resin' }))
    const text = await call(
      readToken,
      'POST',
      '/api/v1/quotes',
      modelForm('quote', { printType: 'filament' }, new File(['not a model'], 'bracket.txt')),
    )

    expect([white.body.material, black.body.material]).toEqual([{ id: 'white' }, { id: 'black' }])
    expect(white.body.total.cost).toBeGreaterThan(black.body.total.cost)
    expect([resin.status, resin.body.error.message, text.status, text.body.error.code]).toEqual([
      400,
      'this workspace does not print that type',
      415,
      'unsupported_media_type',
    ])
  })

  it('prices each request on the printer it has, when two printers share its print type', async () => {
    await seeded(async (seed) => {
      const home = await seed.scoped(workspaces.home)
      await home.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
      await home.changeInventory('printers', (items) => [
        ...items,
        { id: 'mini', name: 'Prusa Mini', printType: 'filament', purchasePrice: 400, lifespanHours: 2000, powerWatts: 80 },
      ])
    })
    const ids: string[] = []
    for (const name of ['First', 'Second'])
      ids.push(
        (await call(writeToken, 'POST', '/api/v1/requests', modelForm('request', { ...link({ name }), sourceUrl: undefined }))).body.id,
      )
    await (await context()).assetQueue.idle()

    const assigned = await Promise.all(ids.map(async (id) => (await call(readToken, 'GET', `/api/v1/requests/${id}`)).body.printer?.id))
    const quoted = await Promise.all(
      ids.map(async (requestId) => (await call(readToken, 'POST', '/api/v1/quotes', { requestId })).body.printer?.id),
    )

    expect(new Set(assigned)).toEqual(new Set(['mk4', 'mini']))
    expect(quoted).toEqual(assigned)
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
        'GET /api/v1/estimate-jobs/{id}/model',
        'GET /api/v1/materials',
        'GET /api/v1/openapi.json',
        'GET /api/v1/printers',
        'GET /api/v1/requests',
        'GET /api/v1/requests/{id}',
        'POST /api/v1/estimate-jobs',
        'POST /api/v1/estimate-jobs/{id}/failure',
        'POST /api/v1/estimate-jobs/{id}/result',
        'POST /api/v1/quotes',
        'POST /api/v1/requests',
        'POST /api/v1/requests/{id}/copies:move',
      ].sort(),
    )
    const routeFiles = (await fs.promises.readdir(path.join(import.meta.dirname, '../routes/api/v1'))).filter((file) => file !== '$.ts')
    const documented = Object.keys(document.body.paths)
    // Every route file is documented, and every documented operation is served: without a token, a served one asks
    // for it, where a path or action with no handler answers 404 and a method with none 405.
    expect(
      routeFiles
        .map((file) =>
          `/api/v1/${file.replace(/\.ts$/, '').replaceAll('[.]', '\u0000').replaceAll('.', '/').replaceAll('\u0000', '.')}`.replace(
            '$id',
            '{id}',
          ),
        )
        .filter((pathname) => {
          const [prefix, action] = pathname.split('$action')
          return !documented.some((served) =>
            action === undefined ? served === prefix : served.startsWith(prefix) && !served.slice(prefix.length).includes('/'),
          )
        }),
    ).toEqual([])
    const answers = await Promise.all(
      operations.map(async (operation) => {
        const [method, pathname] = operation.split(' ')
        return `${operation} ${(await call(undefined, method, pathname.replace('{id}', 'unknown'))).status}`
      }),
    )
    expect(answers).toEqual(operations.map((operation) => `${operation} ${operation.endsWith('/openapi.json') ? 200 : 401}`))
  })

  describe('MCP server', () => {
    it('lists its tools, creates a request from a link, moves a copy, and reads it back through the SDK client', async () => {
      const { app } = await import('./app')
      const { vi } = await import('vitest')
      const capture = vi.spyOn((await app()).telemetry, 'capture')
      const client = await mcpClient(writeToken)

      const { tools } = await client.listTools()
      const created = await client.callTool({ name: 'create_request', arguments: link() })
      const id = (created.structuredContent as { id: string }).id
      const moved = await client.callTool({ name: 'move_copies', arguments: { id, from: 'todo', to: 'in_progress', count: 1 } })
      const read = await client.callTool({ name: 'get_request', arguments: { id } })
      await client.close()

      expect(tools.map(({ name }) => name).sort()).toEqual(
        ['create_request', 'get_request', 'list_materials', 'list_printers', 'list_requests', 'move_copies', 'quote_request'].sort(),
      )
      expect(tools.find(({ name }) => name === 'create_request')?.annotations).toMatchObject({ readOnlyHint: false })
      expect(created.isError).toBeFalsy()
      expect(apiRequestSchema.parse(read.structuredContent)).toMatchObject({
        name: 'Bracket',
        requester: { kind: 'contact', email: 'ada@example.com' },
        stages: expect.objectContaining({ todo: 1, in_progress: 1 }),
      })
      expect(read.structuredContent).toEqual(moved.structuredContent)
      expect(JSON.parse((read.content as [{ text: string }])[0].text)).toEqual(read.structuredContent)
      const board = await (await context()).service.listRequests((await context()).identity)
      expect(board.requests.find((request) => request.id === id)?.counts).toMatchObject({ todo: 1, in_progress: 1 })
      expect(capture.mock.calls.filter(([, event]) => event === 'mcp_tool_called').map(([, , properties]) => properties)).toEqual([
        { tool: 'create_request', outcome: 'success', duration_ms: expect.any(Number), workspace_id: workspaces.home },
        { tool: 'move_copies', outcome: 'success', duration_ms: expect.any(Number), workspace_id: workspaces.home },
        { tool: 'get_request', outcome: 'success', duration_ms: expect.any(Number), workspace_id: workspaces.home },
      ])
    })

    it('answers the same as the REST endpoints', async () => {
      const first = await call(writeToken, 'POST', '/api/v1/requests', link())
      const second = await call(writeToken, 'POST', '/api/v1/requests', link({ name: 'Hinge' }))
      const client = await mcpClient(readToken)

      const listed = await client.callTool({ name: 'list_requests', arguments: { limit: 10 } })
      const paged = await client.callTool({ name: 'list_requests', arguments: { limit: 1, offset: 1 } })
      const printers = await client.callTool({ name: 'list_printers', arguments: {} })
      const materials = await client.callTool({ name: 'list_materials', arguments: {} })
      await client.close()

      expect(listed.structuredContent).toEqual((await call(readToken, 'GET', '/api/v1/requests?limit=10')).body)
      expect((listed.structuredContent as { data: { id: string }[] }).data.map(({ id }) => id)).toEqual([second.body.id, first.body.id])
      expect(paged.structuredContent).toEqual((await call(readToken, 'GET', '/api/v1/requests?limit=1&offset=1')).body)
      expect((paged.structuredContent as { data: { id: string }[] }).data.map(({ id }) => id)).toEqual([first.body.id])
      expect(printers.structuredContent).toEqual((await call(readToken, 'GET', '/api/v1/printers')).body)
      expect(materials.structuredContent).toEqual((await call(readToken, 'GET', '/api/v1/materials')).body)
    })

    it('offers a read-only token only the tools that change nothing', async () => {
      const client = await mcpClient(readToken)

      const { tools } = await client.listTools()
      const refused = await client.callTool({ name: 'create_request', arguments: link() })
      await client.close()

      expect(tools.map(({ name }) => name).sort()).toEqual(
        ['get_request', 'list_materials', 'list_printers', 'list_requests', 'quote_request'].sort(),
      )
      expect(refused.isError).toBe(true)
      expect((await call(readToken, 'GET', '/api/v1/requests')).body.total).toBe(0)
    })

    it('answers errors in the API’s shape and keeps every workspace to itself', async () => {
      const created = await call(writeToken, 'POST', '/api/v1/requests', link())
      const stranger = await mcpClient(otherToken)
      const client = await mcpClient(writeToken)

      const elsewhere = await stranger.callTool({ name: 'get_request', arguments: { id: created.body.id } })
      const moved = await stranger.callTool({
        name: 'move_copies',
        arguments: { id: created.body.id, from: 'todo', to: 'done', count: 1 },
      })
      const unpriced = await client.callTool({ name: 'quote_request', arguments: { requestId: created.body.id } })
      const invalid = await client.callTool({ name: 'create_request', arguments: link({ requester: undefined }) })
      await Promise.all([stranger.close(), client.close()])

      expect(toolError(elsewhere).error.code).toBe('not_found')
      expect(toolError(moved).error.code).toBe('not_found')
      expect(toolError(unpriced).error.code).toBe('conflict')
      expect(invalid.isError).toBe(true)
      expect((await call(readToken, 'GET', `/api/v1/requests/${created.body.id}`)).body.stages.todo).toBe(2)
      expect((await call(readToken, 'GET', '/api/v1/requests')).body.total).toBe(1)
    })

    it('refuses a call without a valid token, and the methods a stateless server has no use for', async () => {
      const message = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      const { handlers } = await route('/api/mcp')
      const post = (token?: string) =>
        handlers.POST!({
          request: new Request('http://localhost/api/mcp', {
            method: 'POST',
            headers: {
              ...(token && { authorization: `Bearer ${token}` }),
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify(message),
          }),
          params: {},
        })

      expect((await post()).status).toBe(401)
      expect((await post(`stlq_api_${'x'.repeat(43)}`)).status).toBe(401)
      expect((await call(readToken, 'GET', '/api/mcp')).status).toBe(405)
      expect((await call(readToken, 'DELETE', '/api/mcp')).status).toBe(405)
    })

    it('takes one message per call, so the rate limit counts every tool call, and a body of up to 64 KB', async () => {
      const { handlers } = await route('/api/mcp')
      const post = async (body: string) => {
        const response = await handlers.POST!({
          request: new Request('http://localhost/api/mcp', {
            method: 'POST',
            headers: {
              authorization: `Bearer ${writeToken}`,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body,
          }),
          params: {},
        })
        return { status: response.status, body: await response.json() }
      }
      const create = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'create_request', arguments: link() } })

      const batch = await post(JSON.stringify([create(1), create(2)]))
      const large = await post(JSON.stringify({ ...create(3), padding: 'x'.repeat(64 * 1024) }))
      const single = await post(JSON.stringify(create(4)))

      expect(batch).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } })
      expect(large).toMatchObject({ status: 413, body: { error: { code: 'payload_too_large' } } })
      expect(single).toMatchObject({ status: 200, body: { id: 4, result: { structuredContent: { name: 'Bracket' } } } })
      expect((await call(readToken, 'GET', '/api/v1/requests')).body.total).toBe(1)
    })
  })
})
