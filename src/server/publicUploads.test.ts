import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boxStl } from '../../e2e/fixtures/stl'
import { PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../core/priceCalculator'
import { DEFAULT_REQUEST_FORM_SETTINGS, PUBLIC_FORM_TOKEN_HEADER, PUBLIC_UPLOAD_LIMITS, REQUEST_FORM_SETTING } from '../core/requestForm'
import { server as serverText } from '../core/i18n/en/server'
import { SLICER_QUOTES_SETTING } from '../core/slicerQuotes'

function cookies(headers: Headers) {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

function metadata(values: Record<string, string>) {
  return Object.entries(values)
    .map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`)
    .join(',')
}

const sameOrigin = { origin: 'http://print.test', 'sec-fetch-site': 'same-origin', 'tus-resumable': '1.0.0' }

// Each test starts the whole application, and the first also warms up the mesh pipeline.
describe('public form uploads', { timeout: 30_000 }, () => {
  let temporary: string
  let address = 0

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-guest-upload-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()
  })

  afterEach(async () => {
    delete process.env.DATA_DIR
    vi.useRealTimers()
    await (await import('./app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  /** A workspace whose form is open with prices, the token its page hands out, and a fresh visitor address. */
  async function openForm(email = 'owner@example.com') {
    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({ body: { email, password: 'password1234', name: 'Owner' }, returnHeaders: true })
    const context = await instance.workspace(new Headers({ cookie: cookies(signup.headers) }))
    await context.repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true })
    await context.repository.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
    const { handlePublicUpload } = await import('./publicUploads')
    address++
    const headers = {
      ...sameOrigin,
      'x-forwarded-for': `203.0.113.${address}`,
      [PUBLIC_FORM_TOKEN_HEADER]: instance.signPublicFormToken(context.workspace.id),
    }
    const create = (bytes: Uint8Array, fileName = 'bracket.stl', extra: Record<string, string> = {}) =>
      handlePublicUpload(
        new Request('http://print.test/api/public-upload', {
          method: 'POST',
          headers: { ...headers, 'upload-length': String(bytes.length), 'upload-metadata': metadata({ filename: fileName }), ...extra },
        }),
      )
    const send = (location: string, bytes: Uint8Array, extra: Record<string, string> = {}) =>
      handlePublicUpload(
        new Request(`http://print.test${location}`, {
          method: 'PATCH',
          headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0', ...extra },
          body: Buffer.from(bytes),
        }),
      )
    const remove = (location: string) => handlePublicUpload(new Request(`http://print.test${location}`, { method: 'DELETE', headers }))
    return { instance, context, headers, create, send, remove, handlePublicUpload }
  }

  it('measures a visitor’s model in the asset worker, with no request and no account', async () => {
    const { context, create, send } = await openForm()
    const bytes = boxStl('bracket', 40, 30, 20)

    const created = await create(bytes)
    expect(created.status).toBe(201)
    const location = created.headers.get('location')!
    expect(location).toMatch(/^\/api\/public-upload\//)
    const uploadId = location.split('/').at(-1)!
    expect(await context.service.publicModel(uploadId)).toBeNull()

    expect((await send(location, bytes)).status).toBe(204)
    expect(await context.service.publicModel(uploadId)).toEqual({
      fileName: 'bracket.stl',
      dimensions: { widthMm: 40, depthMm: 30, heightMm: 20 },
    })
    expect(await context.service.quotePublicRequest({ uploadId, printType: 'resin', quantity: 1 })).toMatchObject({
      status: 'quoted',
      quote: { total: expect.any(Number) },
    })
    expect(await context.repository.listRequests()).toEqual([])
  })

  it('measures a visitor’s STEP model by tessellating it', async () => {
    const { context, create, send } = await openForm()
    const bytes = new Uint8Array(fs.readFileSync(new URL('../../e2e/fixtures/step/cube-with-hole.step', import.meta.url)))

    const location = (await create(bytes, 'bracket.step')).headers.get('location')!
    expect((await send(location, bytes)).status).toBe(204)
    expect(await context.service.publicModel(location.split('/').at(-1)!)).toEqual({
      fileName: 'bracket.step',
      dimensions: { widthMm: 20, depthMm: 20, heightMm: 20 },
    })
  })

  it('removes a model the worker cannot read, so it holds none of the workspace’s allowance', async () => {
    const { context, create, send } = await openForm()
    const { logger } = await import('./logger')
    const failures = vi.spyOn(logger, 'error')
    const bytes = new TextEncoder().encode('solid nothing\nendsolid nothing\n')

    const location = (await create(bytes)).headers.get('location')!
    const refused = await send(location, bytes)

    expect(refused.status).toBe(422)
    expect(await context.repository.guestUpload(location.split('/').at(-1)!, Date.now())).toBeUndefined()
    // A visitor's broken file is their mistake, not a server fault worth an error in the log.
    expect(failures).not.toHaveBeenCalled()
  })

  it('answers an upload that expired while the worker measured it as gone', async () => {
    const { context, create, send } = await openForm()
    const { AssetGenerationQueue } = await import('./assets/queue')
    const bytes = boxStl('bracket', 40, 30, 20)
    const location = (await create(bytes)).headers.get('location')!
    const uploadId = location.split('/').at(-1)!
    vi.spyOn(AssetGenerationQueue.prototype, 'measureModel').mockImplementationOnce(async () => {
      await context.repository.removeGuestUpload(uploadId)
      return { modelDimensions: { widthMm: 40, depthMm: 30, heightMm: 20 }, modelVolumeMm3: 24_000, modelSurfaceAreaMm2: 5_200 }
    })

    expect((await send(location, bytes)).status).toBe(410)
    expect(await context.service.publicModel(uploadId)).toBeNull()
  })

  it('stops resuming an upload once its record is gone', async () => {
    const { context, create, send } = await openForm()
    const bytes = boxStl('bracket', 40, 30, 20)
    const location = (await create(bytes)).headers.get('location')!
    await context.repository.removeGuestUpload(location.split('/').at(-1)!)

    expect((await send(location, bytes)).status).toBe(404)
  })

  it('gives a final answer when the worker cannot measure a model, rather than a server error the browser retries', async () => {
    const { context, create, send } = await openForm()
    const { AssetGenerationQueue, SourceTooLargeError } = await import('./assets/queue')
    const measure = vi.spyOn(AssetGenerationQueue.prototype, 'measureModel')
    const bytes = boxStl('bracket', 40, 30, 20)

    measure.mockRejectedValueOnce(new Error('asset worker timed out'))
    const timedOut = (await create(bytes)).headers.get('location')!
    expect((await send(timedOut, bytes)).status).toBe(422)
    expect(await context.repository.guestUpload(timedOut.split('/').at(-1)!, Date.now())).toBeUndefined()

    measure.mockRejectedValueOnce(new SourceTooLargeError(1, bytes.length))
    const tooLarge = (await create(bytes)).headers.get('location')!
    expect((await send(tooLarge, bytes)).status).toBe(413)
    expect(await context.repository.guestUpload(tooLarge.split('/').at(-1)!, Date.now())).toBeUndefined()
    measure.mockRestore()
  })

  it('tells a visitor the size limit of a format that converts below the upload limit, such as STEP', async () => {
    const { create, send } = await openForm()
    const { AssetGenerationQueue, SourceTooLargeError } = await import('./assets/queue')
    const measure = vi.spyOn(AssetGenerationQueue.prototype, 'measureModel')
    const bytes = boxStl('bracket', 40, 30, 20)

    measure.mockRejectedValueOnce(new SourceTooLargeError(3 * 1024 * 1024, bytes.length))
    const response = await send((await create(bytes)).headers.get('location')!, bytes)
    expect({ status: response.status, body: await response.text() }).toEqual({
      status: 413,
      body: 'models sent through the request form can be up to 3 MB',
    })
    measure.mockRestore()
  })

  it('tells a visitor to try again when their STEP model waited too long for the conversion slot', async () => {
    const { context, create, send } = await openForm()
    const { AssetGenerationQueue, TessellationBusyError } = await import('./assets/queue')
    const measure = vi.spyOn(AssetGenerationQueue.prototype, 'measureModel').mockRejectedValueOnce(new TessellationBusyError())
    const bytes = new Uint8Array(fs.readFileSync(new URL('../../e2e/fixtures/step/cube-with-hole.step', import.meta.url)))

    const location = (await create(bytes, 'bracket.step')).headers.get('location')!
    const response = await send(location, bytes)
    expect(measure).toHaveBeenCalledWith('bracket.step', bytes.length, expect.any(Function))
    measure.mockRestore()

    expect({ status: response.status, body: await response.text() }).toEqual({
      status: 429,
      body: 'other STEP models are converting right now; try again in a minute',
    })
    expect(await context.repository.guestUpload(location.split('/').at(-1)!, Date.now())).toBeUndefined()
  })

  it('tells a visitor to try again when their model waited too long for room in the asset memory budget', async () => {
    const { context, create, send } = await openForm()
    const { AssetGenerationQueue, AssetMemoryBusyError } = await import('./assets/queue')
    const measure = vi.spyOn(AssetGenerationQueue.prototype, 'measureModel').mockRejectedValueOnce(new AssetMemoryBusyError())
    const bytes = new TextEncoder().encode('solid bracket\nendsolid bracket\n')

    const location = (await create(bytes)).headers.get('location')!
    const response = await send(location, bytes)
    measure.mockRestore()

    expect({ status: response.status, body: await response.text() }).toEqual({
      status: 429,
      body: 'other models are being processed right now; try again in a minute',
    })
    expect(await context.repository.guestUpload(location.split('/').at(-1)!, Date.now())).toBeUndefined()
  })

  it('gives the signed-out form, with a token for its uploads, only while it is open', async () => {
    const { instance, context } = await openForm()
    const { publicRequestFormFor } = await import('./fns')

    const form = await publicRequestFormFor(instance, context.workspace.slug)
    expect(form).toMatchObject({ workspaceName: context.workspace.name, printTypes: expect.any(Array) })
    expect((await instance.publicFormWorkspace(form!.formToken))?.workspace.id).toBe(context.workspace.id)
    expect(await publicRequestFormFor(instance, 'no-such-workspace')).toBeNull()

    await context.repository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: false, showPrices: true })
    expect(await publicRequestFormFor(instance, context.workspace.slug)).toBeNull()
  })

  it('answers a workspace whose form is closed without building its runtime', async () => {
    const { instance, context } = await openForm()
    const { publicRequestFormFor, quotePublicFormRequest } = await import('./fns')
    const { WorkspaceRuntimeRegistry } = await import('./workspaceRuntimeRegistry')
    const closed = await instance.repository.createWorkspace({ id: context.identity.id }, 'Closed farm')
    const builds = vi.spyOn(WorkspaceRuntimeRegistry.prototype, 'get')
    const choices = { workspaceSlug: closed.slug, uploadId: 'upload', printType: 'resin' as const, quantity: 1 }

    expect(await publicRequestFormFor(instance, closed.slug)).toBeNull()
    await expect(quotePublicFormRequest(instance, new Request('http://print.test/'), choices)).rejects.toMatchObject({ status: 404 })
    expect(builds).not.toHaveBeenCalled()
    expect(await publicRequestFormFor(instance, context.workspace.slug)).not.toBeNull()
    expect(builds).toHaveBeenCalled()
  })

  it('quotes until a visitor uses its share for the minute, then says when to ask again, and leaves other visitors alone', async () => {
    const { instance, context, create, send } = await openForm()
    const { quotePublicFormRequest } = await import('./fns')
    const { publicFormLimiter, PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE } = await import('./publicRequestForm')
    const bytes = boxStl('bracket', 40, 30, 20)
    const location = (await create(bytes)).headers.get('location')!
    await send(location, bytes)
    const take = publicFormLimiter()
    const choices = {
      workspaceSlug: context.workspace.slug,
      uploadId: location.split('/').at(-1)!,
      printType: 'resin' as const,
      quantity: 1,
    }
    const from = (visitor: string) => new Request('http://print.test/', { headers: { 'x-forwarded-for': visitor } })

    for (let ask = 0; ask < PUBLIC_QUOTES_PER_CLIENT_PER_MINUTE; ask++)
      expect(await quotePublicFormRequest(instance, from('198.51.100.9'), choices, take)).toMatchObject({ status: 'quoted' })
    expect(await quotePublicFormRequest(instance, from('198.51.100.9'), choices, take)).toEqual({
      status: 'rate-limited',
      retryAfterSeconds: expect.any(Number),
    })
    // Over its share, the visitor gets the same answer for a slug that names no workspace.
    expect(
      await quotePublicFormRequest(instance, from('198.51.100.9'), { ...choices, workspaceSlug: 'no-such-workspace' }, take),
    ).toMatchObject({
      status: 'rate-limited',
    })
    expect(await quotePublicFormRequest(instance, from('198.51.100.10'), choices, take)).toMatchObject({ status: 'quoted' })
    await expect(
      quotePublicFormRequest(instance, from('198.51.100.10'), { ...choices, workspaceSlug: 'no-such-workspace' }, take),
    ).rejects.toMatchObject({
      status: 404,
    })
  })

  it('removes an abandoned upload, and its file, once it expires', async () => {
    const { instance, context, create, send } = await openForm()
    const bytes = boxStl('bracket', 40, 30, 20)
    const location = (await create(bytes)).headers.get('location')!
    const uploadId = location.split('/').at(-1)!
    await send(location, bytes)
    expect(await instance.uploadDatastore.getUpload(uploadId)).toMatchObject({ id: uploadId })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + PUBLIC_UPLOAD_LIMITS.ttlMs + 1)
    const { app, resetApp } = await import('./app')
    await resetApp()
    const restarted = await app()
    const repository = await restarted.repository.scoped(context.workspace.id)

    await vi.waitFor(async () => expect(await repository.guestUpload(uploadId, 0)).toBeUndefined())
    await vi.waitFor(async () => expect(await restarted.uploadDatastore.getUpload(uploadId).catch(() => undefined)).toBeUndefined())
  })

  it('refuses an upload without the form page’s token, or with one from another deployment', async () => {
    const { headers, handlePublicUpload } = await openForm()
    const bytes = boxStl('bracket', 10, 10, 10)
    const post = (token?: string) => {
      const { [PUBLIC_FORM_TOKEN_HEADER]: _, ...rest } = headers
      return handlePublicUpload(
        new Request('http://print.test/api/public-upload', {
          method: 'POST',
          headers: {
            ...rest,
            ...(token === undefined ? {} : { [PUBLIC_FORM_TOKEN_HEADER]: token }),
            'upload-length': String(bytes.length),
            'upload-metadata': metadata({ filename: 'bracket.stl' }),
          },
        }),
      )
    }

    expect((await post()).status).toBe(401)
    expect((await post(`${headers[PUBLIC_FORM_TOKEN_HEADER].split('.')[0]}.forged`)).status).toBe(401)
  })

  it('refuses a token once it expires', async () => {
    const { create } = await openForm()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 7 * 60 * 60_000)

    expect((await create(boxStl('bracket', 10, 10, 10))).status).toBe(401)
  })

  it('refuses an upload from another site', async () => {
    const { create } = await openForm()

    const response = await create(boxStl('bracket', 10, 10, 10), 'bracket.stl', {
      origin: 'https://elsewhere.test',
      'sec-fetch-site': 'cross-site',
    })

    expect(response.status).toBe(403)
  })

  it('stops taking uploads while the form is closed', async () => {
    const { context, create } = await openForm()
    await context.repository.setSetting(REQUEST_FORM_SETTING, DEFAULT_REQUEST_FORM_SETTINGS)

    expect((await create(boxStl('bracket', 10, 10, 10))).status).toBe(404)
  })

  it('refuses files that are not models, and models over the guest size limit', async () => {
    const { create } = await openForm()

    expect((await create(boxStl('bracket', 10, 10, 10), 'bracket.zip')).status).toBe(415)
    expect((await create(new Uint8Array(1), 'huge.stl', { 'upload-length': String(PUBLIC_UPLOAD_LIMITS.maxBytes + 1) })).status).toBe(413)
  })

  it('limits how many uploads one visitor address starts', async () => {
    const { create, remove } = await openForm()
    const bytes = boxStl('bracket', 10, 10, 10)
    for (let index = 0; index < PUBLIC_UPLOAD_LIMITS.perClient.uploads; index++) {
      const created = await create(bytes)
      expect(created.status).toBe(201)
      // Removed at once, so only the count started, not the count held, can refuse the next one.
      expect((await remove(created.headers.get('location')!)).status).toBe(204)
    }

    expect((await create(bytes)).status).toBe(429)
  })

  it('holds one visitor address to a few uploads at once in a workspace, and logs the refusal', async () => {
    const { context, create } = await openForm()
    const { logger } = await import('./logger')
    const warnings = vi.spyOn(logger, 'warn')
    const bytes = boxStl('bracket', 10, 10, 10)
    for (let index = 0; index < PUBLIC_UPLOAD_LIMITS.perClient.held; index++) expect((await create(bytes)).status).toBe(201)

    const refused = await create(bytes)
    expect(refused.status).toBe(429)
    expect(await refused.text()).toBe(serverText.publicUpload.tooMany)
    expect(warnings).toHaveBeenCalledWith(
      { event: 'guest_upload_refused', workspace_id: context.workspace.id, status: 429 },
      'guest upload refused',
    )
    expect((await create(bytes, 'bracket.stl', { 'x-forwarded-for': '198.51.100.77' })).status).toBe(201)
  })

  it('lets an upload that stops arriving expire within minutes, while each chunk gives it more time', async () => {
    const { context, create, send } = await openForm()
    const bytes = boxStl('bracket', 40, 30, 20)
    const stalled = (await create(bytes)).headers.get('location')!
    const arriving = (await create(bytes)).headers.get('location')!
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })

    vi.setSystemTime(start + PUBLIC_UPLOAD_LIMITS.idleMs - 1_000)
    expect((await send(arriving, bytes.slice(0, 100))).status).toBe(204)
    vi.setSystemTime(start + PUBLIC_UPLOAD_LIMITS.idleMs + 1)
    expect((await send(stalled, bytes)).status).toBe(404)
    vi.setSystemTime(start + 2 * PUBLIC_UPLOAD_LIMITS.idleMs - 2_000)
    expect((await send(arriving, bytes.slice(100), { 'upload-offset': '100' })).status).toBe(204)
    expect(await context.service.publicModel(arriving.split('/').at(-1)!)).toMatchObject({ fileName: 'bracket.stl' })
  })

  it('keeps an upload whose last byte arrived while a busy asset queue keeps it waiting to be measured', async () => {
    const { context, create, send } = await openForm()
    const bytes = boxStl('bracket', 40, 30, 20)
    const location = (await create(bytes)).headers.get('location')!
    const measureModel = context.assetQueue.measureModel.bind(context.assetQueue)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.spyOn(context.assetQueue, 'measureModel').mockImplementation(async (fileName, size, read) => {
      // A proxy cuts the long final PATCH, and the browser's retry asks where the upload stands, as a HEAD does.
      vi.setSystemTime(Date.now() + 60_000)
      expect(await context.service.keepGuestUploadAlive(location.split('/').at(-1)!)).toBe(true)
      // Other jobs hold the worker's byte budget past the idle window before this model's turn comes.
      vi.setSystemTime(Date.now() + PUBLIC_UPLOAD_LIMITS.idleMs + 60_000)
      return await measureModel(fileName, size, read)
    })

    expect((await send(location, bytes)).status).toBe(204)
    expect(await context.service.publicModel(location.split('/').at(-1)!)).toMatchObject({ fileName: 'bracket.stl' })
  })

  it('keeps one workspace’s token away from another workspace’s uploads', async () => {
    const { instance, context, headers, create, send, handlePublicUpload } = await openForm()
    const other = await instance.repository.createWorkspace({ id: context.identity.id }, 'Second farm')
    const otherRepository = await instance.repository.scoped(other.id)
    await otherRepository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'second') })
    await otherRepository.setSetting(REQUEST_FORM_SETTING, { ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: true, showPrices: true })
    await otherRepository.setSetting(PRICE_CALCULATOR_SETTING, DEFAULT_PRICE_CALCULATOR_SETTINGS)
    const otherToken = instance.signPublicFormToken(other.id)
    const bytes = boxStl('bracket', 10, 10, 10)
    const location = (await create(bytes)).headers.get('location')!

    const crossed = await handlePublicUpload(
      new Request(`http://print.test${location}`, {
        method: 'PATCH',
        headers: {
          ...headers,
          [PUBLIC_FORM_TOKEN_HEADER]: otherToken,
          'content-type': 'application/offset+octet-stream',
          'upload-offset': '0',
        },
        body: Buffer.from(bytes),
      }),
    )

    expect(crossed.status).toBe(404)
    const deleted = await handlePublicUpload(
      new Request(`http://print.test${location}`, { method: 'DELETE', headers: { ...headers, [PUBLIC_FORM_TOKEN_HEADER]: otherToken } }),
    )
    expect(deleted.status).toBe(404)
    expect((await send(location, bytes)).status).toBe(204)
  })

  it('lets a slicer worker estimate a visitor’s upload for its quote, fetching the model as it was uploaded', async () => {
    const { context, create, send } = await openForm()
    const bytes = boxStl('bracket', 40, 30, 20)
    const location = (await create(bytes)).headers.get('location')!
    expect((await send(location, bytes)).status).toBe(204)
    const uploadId = location.split('/').at(-1)!
    const profiles = { machine: '{}', process: '{}', filament: '{}' }
    await context.repository.changeInventory('quotingPresets', () => [
      { id: 'pla', name: 'Any PLA', engine: 'orcaslicer', profiles, digest: 'digest' },
    ])
    await context.repository.setSetting(SLICER_QUOTES_SETTING, { enabled: true })
    // The preset proving itself against recorded plates is the service's to check; this asks for the estimate directly.
    await context.repository.requestGuestEstimate({ uploadId, presetId: 'pla', presetDigest: 'digest', requestedAt: Date.now() })
    const token = `stlq_slicer_${'g'.repeat(43)}`
    const { hashToken } = await import('./app')
    await context.repository.createApiToken(
      { id: 'worker', name: 'worker', scope: 'estimate', tokenHash: hashToken(token), createdBy: context.identity.id },
      Date.now(),
      20,
    )
    const { claimEstimateJob, getEstimateModel, postEstimateResult } = await import('./apiEstimates')
    const authorization = { authorization: `Bearer ${token}` }

    const claimed = await claimEstimateJob({
      request: new Request('http://print.test/api/v1/estimate-jobs', { method: 'POST', headers: authorization }),
    })
    const job = (await claimed.json()) as { id: string; model: { format: string; url: string } }
    const fetched = await getEstimateModel({
      request: new Request(`http://print.test${job.model.url}`, { headers: authorization }),
      params: { id: job.id },
    })
    const posted = await postEstimateResult({
      request: new Request(`http://print.test/api/v1/estimate-jobs/${job.id}/result`, {
        method: 'POST',
        headers: { ...authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ seconds: 3_000, grams: 30, engineVersion: '2.5.4', presetDigest: 'digest' }),
      }),
      params: { id: job.id },
    })

    expect(claimed.status).toBe(201)
    expect(job).toMatchObject({ id: expect.stringMatching(/^guest-/), model: { format: 'stl' } })
    expect(fetched.headers.get('cache-control')).toBe('private, no-store')
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(new Uint8Array(bytes))
    expect(await posted.json()).toEqual({ id: job.id, status: 'done', seconds: 3_000, grams: 30 })
    expect(await context.service.quotePublicRequest({ uploadId, printType: 'filament', quantity: 1 })).toMatchObject({
      status: 'quoted',
      quote: { source: 'slicer' },
    })
  })
})

describe('a visitor’s finished upload as a slicer worker fetches it', () => {
  /** A remote store whose upload of `size` bytes reads as `source`, as an S3 store does. */
  function remoteStore(size: number, read: () => Promise<import('node:stream').Readable>) {
    return { getUpload: async () => ({ id: 'up', size, offset: size, storage: { type: 's3' } }), read } as never
  }

  it('lets go of the stored stream once the worker stops reading, even mid-chunk', async () => {
    const { Readable } = await import('node:stream')
    const { finishedGuestUpload } = await import('./publicUploads')
    // A storage connection that sends one chunk and then stalls, as a slow S3 read does.
    const source = new Readable({ read() {} })
    source.push(Buffer.from('solid'))
    const upload = await finishedGuestUpload(
      remoteStore(10, async () => source),
      'up',
    )
    const reader = upload!.stream.getReader()

    expect(new TextDecoder().decode((await reader.read()).value)).toBe('solid')
    const stalled = reader.read()
    await reader.cancel()
    await stalled
    await vi.waitFor(() => expect(source.destroyed).toBe(true))
  })

  it('cuts the download off past the size the upload declared', async () => {
    const { Readable } = await import('node:stream')
    const { finishedGuestUpload } = await import('./publicUploads')
    const source = Readable.from([Buffer.alloc(6), Buffer.alloc(6)])
    const upload = await finishedGuestUpload(
      remoteStore(10, async () => source),
      'up',
    )

    await expect(new Response(upload!.stream).arrayBuffer()).rejects.toThrow()
    expect(source.destroyed).toBe(true)
  })

  it('answers a stored upload that cannot be read as gone, with nothing thrown for the route to log', async () => {
    const { finishedGuestUpload } = await import('./publicUploads')
    const upload = await finishedGuestUpload(
      remoteStore(10, async () => Promise.reject(new Error('read failed for /stored/path'))),
      'up',
    )

    expect(upload).toBeUndefined()
  })
})
