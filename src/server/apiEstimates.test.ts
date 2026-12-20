import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiTokenScope } from '../core/apiTokens'

const estimateToken = `stlq_slicer_${'e'.repeat(43)}`
const writeToken = `stlq_api_${'w'.repeat(43)}`
const otherToken = `stlq_slicer_${'o'.repeat(43)}`
// Tokens whose prefix names another kind than the scope they were stored with.
const estimateAsApi = `stlq_api_${'x'.repeat(43)}`
const writeAsSlicer = `stlq_slicer_${'y'.repeat(43)}`
const model = new TextEncoder().encode('solid cube\nendsolid cube\n')
let temporary: string
/** The cube's key in storage, which a test removes to stand for a model lost from it. */
let storedModel: string
let digest: string

function call(token: string, url: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  return new Request(`http://localhost${url}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  })
}

async function claim(token: string) {
  const { claimEstimateJob } = await import('./apiEstimates')
  return await claimEstimateJob({ request: call(token, '/api/v1/estimate-jobs', { method: 'POST' }) })
}

async function action(token: string, id: string, name: string, body?: unknown) {
  const { actionHandlers } = await import('./apiV1')
  const { getEstimateModel, postEstimateFailure, postEstimateResult } = await import('./apiEstimates')
  const handlers = actionHandlers({
    model: { GET: getEstimateModel },
    result: { POST: postEstimateResult },
    failure: { POST: postEstimateFailure },
  })
  const method = body === undefined ? 'GET' : 'POST'
  return await handlers[method]({
    request: call(token, `/api/v1/estimate-jobs/${id}/${name}`, { method, body }),
    params: { id, action: name },
  })
}

describe('slicer estimate API', () => {
  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-api-estimates-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const { requests, user } = await import('../db/schema')
    const { createAssetKey } = await import('../core/assetKeys')
    const { quotingPresetDigest } = await import('../core/quotingPresets')
    const { hashToken } = await import('./app')
    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    let modelPath: string
    try {
      const now = new Date()
      await seed.database
        .insert(user)
        .values({
          id: 'owner',
          name: 'owner',
          email: 'owner@example.com',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
          role: 'requester',
        })
        .run()
      const home = await seed.createWorkspace({ id: 'owner' }, 'Home')
      const other = await seed.createWorkspace({ id: 'owner' }, 'Other')
      const homeRepository = await seed.scoped(home.id)
      const otherRepository = await seed.scoped(other.id)
      const profiles = { machine: '{"inherits":"Bambu Lab A1 0.4 nozzle"}', process: '{"layer_height":"0.2"}', filament: '{}' }
      digest = await quotingPresetDigest({ engine: 'orcaslicer', profiles })
      for (const repository of [homeRepository, otherRepository])
        await repository.changeInventory('quotingPresets', () => [{ id: 'pla', name: 'A1 PLA', engine: 'orcaslicer', profiles, digest }])
      const requestId = await homeRepository.createRequest({
        name: 'Cube',
        fileName: 'cube.stl',
        filePath: 'pending',
        quantity: 1,
        ownerUserId: 'owner',
      })
      modelPath = createAssetKey(requestId, 'cube.stl')
      await seed.database.update(requests).set({ filePath: modelPath }).run()
      const issue = (id: string, token: string, scope: ApiTokenScope) => ({
        id,
        name: id,
        scope,
        tokenHash: hashToken(token),
        createdBy: 'owner',
      })
      await homeRepository.createApiToken(issue('worker', estimateToken, 'estimate'), Date.now(), 20)
      await homeRepository.createApiToken(issue('site', writeToken, 'write'), Date.now(), 20)
      await homeRepository.createApiToken(issue('estimate-as-api', estimateAsApi, 'estimate'), Date.now(), 20)
      await homeRepository.createApiToken(issue('write-as-slicer', writeAsSlicer, 'write'), Date.now(), 20)
      await otherRepository.createApiToken(issue('other', otherToken, 'estimate'), Date.now(), 20)
    } finally {
      await seed.close()
    }
    const { app } = await import('./app')
    const context = await (await app()).apiWorkspace(estimateToken)
    await context!.assets.write(modelPath, model)
    storedModel = modelPath
    // The first test also loads the app and migrates a fresh database, which a busy machine can take past the default.
  }, 30_000)

  afterEach(async () => {
    delete process.env.DATA_DIR
    delete process.env.PRINTS_DIR
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('claims a request with its preset’s profiles, serves its model, and stores the estimate', async () => {
    const claimed = await claim(estimateToken)
    const job = await claimed.json()

    expect({ status: claimed.status, location: claimed.headers.get('location'), job }).toEqual({
      status: 201,
      location: `/api/v1/estimate-jobs/${job.id}`,
      job: {
        id: expect.any(String),
        attempt: 1,
        leaseExpiresAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        model: { format: 'stl', url: `/api/v1/estimate-jobs/${job.id}/model` },
        preset: {
          id: 'pla',
          name: 'A1 PLA',
          engine: 'orcaslicer',
          digest,
          profiles: { machine: { inherits: 'Bambu Lab A1 0.4 nozzle' }, process: { layer_height: '0.2' }, filament: {} },
        },
      },
    })

    const download = await action(estimateToken, job.id, 'model')
    expect({
      status: download.status,
      type: download.headers.get('content-type'),
      body: new Uint8Array(await download.arrayBuffer()),
    }).toEqual({
      status: 200,
      type: 'model/stl',
      body: model,
    })

    const stored = await action(estimateToken, job.id, 'result', {
      seconds: 2430,
      grams: 24.9,
      engineVersion: '2.5.4',
      presetDigest: digest,
    })
    expect({ status: stored.status, body: await stored.json() }).toEqual({
      status: 200,
      body: { id: job.id, status: 'done', seconds: 2430, grams: 24.9 },
    })
    expect((await claim(estimateToken)).status).toBe(204)
  })

  it('records a claim that found work, never a poll that found none', async () => {
    const { app } = await import('./app')
    const capture = vi.spyOn((await app()).telemetry, 'capture')

    const statuses = [(await claim(estimateToken)).status, (await claim(estimateToken)).status]

    expect(statuses).toEqual([201, 204])
    expect(capture.mock.calls.filter(([, event]) => event === 'api_request_completed').map(([, , properties]) => properties)).toEqual([
      { endpoint: 'POST /api/v1/estimate-jobs', status: 201, workspace_id: expect.any(String) },
    ])
  })

  it('answers a claim whose model is gone from storage with 404, and logs no path or file name', async () => {
    const { app } = await import('./app')
    const { logger } = await import('./logger')
    const warn = vi.spyOn(logger, 'warn')
    const job = await (await claim(estimateToken)).json()
    await (await (await app()).apiWorkspace(estimateToken))!.assets.remove(storedModel)

    const download = await action(estimateToken, job.id, 'model')

    expect(download.status).toBe(404)
    expect(warn).toHaveBeenCalledWith(
      { event: 'estimate_model_missing', outcome: 'error', code: 'ENOENT' },
      'estimate model missing in storage',
    )
  })

  it('stores a worker’s failure with its code', async () => {
    const job = await (await claim(estimateToken)).json()

    const failed = await action(estimateToken, job.id, 'failure', { code: 'out_of_memory', detail: 'killed at 2 GiB' })

    expect(await failed.json()).toEqual({ id: job.id, status: 'failed', failureCode: 'out_of_memory' })
  })

  it('refuses an estimate outside the limits a print can have', async () => {
    const job = await (await claim(estimateToken)).json()

    const refused = await action(estimateToken, job.id, 'result', {
      seconds: -1,
      grams: 24.9,
      engineVersion: '2.5.4',
      presetDigest: digest,
    })

    expect({ status: refused.status, body: await refused.json() }).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_request' } },
    })
  })

  it('opens the estimate endpoints to estimate tokens alone, and nothing else to them', async () => {
    const { listPrinters } = await import('./apiV1')
    const { mcpEndpoint } = await import('./mcp')

    const fromWriteToken = await claim(writeToken)
    const fromEstimateToken = await listPrinters({ request: call(estimateToken, '/api/v1/printers') })
    const overMcp = await mcpEndpoint({
      request: call(estimateToken, '/api/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }),
    })

    expect([fromWriteToken.status, fromEstimateToken.status, overMcp.status]).toEqual([403, 403, 403])
    expect((await fromWriteToken.json()).error.message).toMatch(/slicer worker token/)
    expect((await fromEstimateToken.json()).error.message).toMatch(/slicer worker’s/)
  })

  it('refuses a token whose prefix names another kind than its scope', async () => {
    const { listPrinters } = await import('./apiV1')

    const statuses = [
      (await claim(estimateAsApi)).status,
      (await listPrinters({ request: call(estimateAsApi, '/api/v1/printers') })).status,
      (await claim(writeAsSlicer)).status,
      (await listPrinters({ request: call(writeAsSlicer, '/api/v1/printers') })).status,
    ]

    expect(statuses).toEqual([401, 401, 401, 401])
  })

  it('records no use of a token refused for its prefix', async () => {
    const { listPrinters } = await import('./apiV1')
    const { DrizzleRepository } = await import('../db/repository')
    const { apiTokens } = await import('../db/schema')

    await claim(estimateAsApi)
    await listPrinters({ request: call(writeAsSlicer, '/api/v1/printers') })

    const seed = await DrizzleRepository.open(path.join(process.env.DATA_DIR!, 'stlquest.sqlite'))
    let used: { id: string; lastUsedAt: number | null }[]
    try {
      used = await seed.database.select({ id: apiTokens.id, lastUsedAt: apiTokens.lastUsedAt }).from(apiTokens).all()
    } finally {
      await seed.close()
    }
    expect(used.filter(({ lastUsedAt }) => lastUsedAt !== null).map(({ id }) => id)).toEqual(['worker'])
  })

  it('acts for a worker with an identity that only the estimate methods accept', async () => {
    const { app } = await import('./app')
    const { service, identity } = (await (await app()).apiWorkspace(estimateToken))!
    const refusal = async (pending: () => Promise<unknown>) => {
      try {
        await pending()
        return 200
      } catch (error) {
        return (error as Response).status
      }
    }

    const refusals = await Promise.all([
      refusal(() => service.listApiTokens(identity)),
      refusal(() => service.notificationPreferences(identity)),
    ])

    expect(refusals).toEqual([403, 403])
    expect((await claim(estimateToken)).status).toBe(201)
  })

  it('keeps another workspace’s worker away from this workspace’s requests and claims', async () => {
    const job = await (await claim(estimateToken)).json()

    expect((await claim(otherToken)).status).toBe(204)
    expect((await action(otherToken, job.id, 'model')).status).toBe(404)
    const refused = await action(otherToken, job.id, 'result', { seconds: 1, grams: 1, engineVersion: '2.5.4', presetDigest: digest })
    expect(refused.status).toBe(404)
  })

  it('answers an action that does not exist as a path that does not', async () => {
    const response = await action(estimateToken, 'any', 'cancel', {})

    expect({ status: response.status, body: await response.json() }).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } })
  })
})
