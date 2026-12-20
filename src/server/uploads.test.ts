import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportBinaryStl } from '../core/mesh/stl'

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

describe('tus upload transport', () => {
  let temporary: string | undefined

  afterEach(async () => {
    delete process.env.DATA_DIR
    delete process.env.STLQUEST_HOSTED
    delete process.env.BETTER_AUTH_URL
    vi.useRealTimers()
    await (await import('./app')).resetApp()
    vi.resetModules()
    if (temporary) await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  it('rejects uploads to fallback local storage in hosted mode', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-hosted-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.STLQUEST_HOSTED = 'true'
    process.env.BETTER_AUTH_URL = 'http://print.test'

    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const { handleUpload } = await import('./uploads')
    const response = await handleUpload(
      new Request('http://print.test/api/upload', {
        method: 'POST',
        headers: {
          cookie: cookies(signup.headers),
          origin: 'http://print.test',
          'sec-fetch-site': 'same-origin',
          'tus-resumable': '1.0.0',
          'upload-length': '100',
          'upload-metadata': metadata({
            filename: 'probe.stl',
            name: 'Probe',
            quantity: '1',
            requestedPrintType: 'resin',
          }),
        },
      }),
    )

    expect(response.status).toBe(503)
  })

  it('takes a STEP model and refuses a file that is not a model', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-formats-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()

    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const { handleUpload } = await import('./uploads')
    const create = async (filename: string) =>
      await handleUpload(
        new Request('http://print.test/api/upload', {
          method: 'POST',
          headers: {
            cookie: cookies(signup.headers),
            origin: 'http://print.test',
            'sec-fetch-site': 'same-origin',
            'tus-resumable': '1.0.0',
            'upload-length': '100',
            'upload-metadata': metadata({ filename, name: 'Bracket', quantity: '1', requestedPrintType: 'resin' }),
          },
        }),
      )

    expect((await create('bracket.STEP')).status).toBe(201)
    expect((await create('bracket.stp')).status).toBe(201)
    const refused = await create('notes.txt')
    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain('only .stl, .3mf, .obj, .step, .stp files are accepted')
  })

  it('creates, completes, and safely resumes an authenticated upload', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const prints = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: prints })
    await repository.close()

    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = {
      cookie: cookies(signup.headers),
      origin: 'http://print.test',
      'sec-fetch-site': 'same-origin',
      'tus-resumable': '1.0.0',
    }
    const { handleUpload } = await import('./uploads')
    const bytes = exportBinaryStl(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), new Uint32Array([0, 1, 2]))

    const created = await handleUpload(
      new Request('http://print.test/api/upload', {
        method: 'POST',
        headers: {
          ...headers,
          'upload-length': String(bytes.length),
          'upload-metadata': metadata({
            filename: 'probe.stl',
            name: 'Probe',
            quantity: '1',
            requestedPrintType: 'resin',
          }),
        },
      }),
    )
    expect(created.status).toBe(201)
    const location = created.headers.get('location')
    expect(location).toMatch(/^\/api\/upload\//)

    const completed = await handleUpload(
      new Request(`http://print.test${location}`, {
        method: 'PATCH',
        headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0' },
        body: Buffer.from(bytes),
      }),
    )
    expect(completed.status).toBe(204)
    expect(completed.headers.get('x-request-id')).toBeTruthy()
    expect(await instance.repository.listRequests()).toMatchObject([
      { name: 'Probe', fileName: 'probe.stl', ownerEmail: 'owner@example.com', ownerName: 'Owner' },
    ])
    await (await instance.workspace(new Headers(headers))).assetQueue.idle()

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000)
    const resumed = await handleUpload(new Request(`http://print.test${location}`, { method: 'HEAD', headers }))
    expect(resumed.status).toBe(200)
    expect(resumed.headers.get('upload-offset')).toBe(String(bytes.length))
    expect(await instance.repository.listRequests()).toHaveLength(1)
  })

  it('rejects an in-flight upload after the active workspace changes', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-workspace-switch-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'primary-prints') })
    await repository.close()

    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'switcher@example.com', password: 'password1234', name: 'Switcher' },
      returnHeaders: true,
    })
    const headers = {
      cookie: cookies(signup.headers),
      origin: 'http://print.test',
      'sec-fetch-site': 'same-origin',
      'tus-resumable': '1.0.0',
    }
    const primary = await instance.workspace(new Headers(headers))
    const secondary = await instance.repository.createWorkspace(primary.identity, 'Secondary farm')
    await (
      await instance.repository.scoped(secondary.id)
    ).setSetting('storage', {
      adapter: 'local',
      root: path.join(temporary, 'secondary-prints'),
    })
    const { handleUpload } = await import('./uploads')
    const bytes = exportBinaryStl(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), new Uint32Array([0, 1, 2]))
    const created = await handleUpload(
      new Request('http://print.test/api/upload', {
        method: 'POST',
        headers: {
          ...headers,
          'upload-length': String(bytes.length),
          'upload-metadata': metadata({ filename: 'switch.stl', name: 'Switch model', quantity: '1', requestedPrintType: 'resin' }),
        },
      }),
    )
    const location = created.headers.get('location')
    expect(location).toBeTruthy()

    await instance.setActiveWorkspace(secondary.id, new Headers(headers))
    const completed = await handleUpload(
      new Request(`http://print.test${location}`, {
        method: 'PATCH',
        headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0' },
        body: Buffer.from(bytes),
      }),
    )

    expect(completed.status).toBe(409)
    expect(await primary.repository.listRequests()).toHaveLength(0)
    expect(await (await instance.repository.scoped(secondary.id)).listRequests()).toHaveLength(0)
  })

  it('automatically assigns uploads to a compatible printer', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-mixed-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const prints = path.join(temporary, 'prints')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: prints })
    await repository.changeInventory('printers', () => [
      { id: 'resin-printer', name: 'Resin printer', printType: 'resin', widthMm: 100, depthMm: 60, heightMm: 150 },
      { id: 'filament-printer', name: 'Filament printer', printType: 'filament', widthMm: 220, depthMm: 220, heightMm: 250 },
    ])
    await repository.close()

    const { app } = await import('./app')
    const instance = await app()
    const signup = await instance.auth.api.signUpEmail({
      body: { email: 'owner@example.com', password: 'password1234', name: 'Owner' },
      returnHeaders: true,
    })
    const headers = {
      cookie: cookies(signup.headers),
      origin: 'http://print.test',
      'sec-fetch-site': 'same-origin',
      'tus-resumable': '1.0.0',
    }
    const { handleUpload } = await import('./uploads')
    const bytes = exportBinaryStl(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), new Uint32Array([0, 1, 2]))
    const created = await handleUpload(
      new Request('http://print.test/api/upload', {
        method: 'POST',
        headers: {
          ...headers,
          'upload-length': String(bytes.length),
          'upload-metadata': metadata({
            filename: 'filament.stl',
            name: 'Filament model',
            quantity: '1',
            requestedPrintType: 'filament',
            printerId: 'filament-printer',
          }),
        },
      }),
    )
    const location = created.headers.get('location')
    expect(location).toBeTruthy()

    const completed = await handleUpload(
      new Request(`http://print.test${location}`, {
        method: 'PATCH',
        headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0' },
        body: Buffer.from(bytes),
      }),
    )

    expect(completed.status).toBe(204)
    expect(await instance.repository.listRequests()).toMatchObject([
      { name: 'Filament model', requestedPrintType: undefined, printerId: 'filament-printer' },
    ])
    await (await instance.workspace(new Headers(headers))).assetQueue.idle()
  })

  async function startUploads(name: string, count: number) {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), `stlquest-tus-${name}-`))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()
    const { app } = await import('./app')
    const signup = await (
      await app()
    ).auth.api.signUpEmail({
      body: { email: `${name}@example.com`, password: 'password1234', name: 'Uploader' },
      returnHeaders: true,
    })
    const headers = {
      cookie: cookies(signup.headers),
      origin: 'http://print.test',
      'sec-fetch-site': 'same-origin',
      'tus-resumable': '1.0.0',
    }
    const { handleUpload } = await import('./uploads')
    const create = () =>
      handleUpload(
        new Request('http://print.test/api/upload', {
          method: 'POST',
          headers: {
            ...headers,
            'upload-length': '1024',
            'upload-metadata': metadata({ filename: 'model.stl', name: 'Model', quantity: '1', requestedPrintType: 'resin' }),
          },
        }),
      )
    const locations = []
    for (let index = 0; index < count; index++) locations.push((await create()).headers.get('location'))
    return { create, headers, handleUpload, locations }
  }

  it('requires a declared length before creating a reservation', async () => {
    const { headers, handleUpload, create } = await startUploads('length', 0)
    const response = await handleUpload(
      new Request('http://print.test/api/upload', {
        method: 'POST',
        headers: {
          ...headers,
          'upload-defer-length': '1',
          'upload-metadata': metadata({ filename: 'model.stl', name: 'Model', quantity: '1', requestedPrintType: 'resin' }),
        },
      }),
    )
    expect(response.status).toBe(501)
    const supported = await handleUpload(new Request('http://print.test/api/upload', { method: 'OPTIONS', headers }))
    expect(supported.headers.get('tus-extension')?.split(',')).not.toContain('creation-defer-length')
    for (let index = 0; index < 3; index++) expect((await create()).status).toBe(201)
  })

  it('explains why an upload over the unfinished-upload limit is rejected', async () => {
    const { create } = await startUploads('limit', 3)
    const rejected = await create()
    expect([rejected.status, await rejected.text()]).toEqual([429, 'too many incomplete uploads'])
  })

  it('frees an unfinished-upload slot when an upload is cancelled', async () => {
    const { create, headers, handleUpload, locations } = await startUploads('cancel', 3)
    const cancelled = await handleUpload(new Request(`http://print.test${locations[0]}`, { method: 'DELETE', headers }))
    expect(cancelled.status).toBe(204)
    expect((await create()).status).toBe(201)
  })

  it('keeps the ownership record when cancellation needs to be retried', async () => {
    const { headers, handleUpload, locations } = await startUploads('retry-cancel', 1)
    const { app } = await import('./app')
    const instance = await app()
    const context = await instance.workspace(new Headers(headers))
    const uploadId = locations[0]!.split('/').at(-1)!
    vi.spyOn(instance.uploadDatastore, 'remove').mockRejectedValueOnce(new Error('storage unavailable'))
    const cancel = () => handleUpload(new Request('http://print.test' + locations[0], { method: 'DELETE', headers }))
    expect((await cancel()).status).toBe(500)
    expect(await context.repository.canCancelUpload(uploadId, context.identity.id)).toBe(true)
    expect((await cancel()).status).toBe(204)
  })

  it('frees unfinished-upload slots held by uploads that stopped making progress', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { create } = await startUploads('idle', 3)
    vi.setSystemTime(Date.now() + 16 * 60_000)
    expect((await create()).status).toBe(201)
  })

  // Root ignores file permissions, so the unwritable upload cannot fail there.
  it.skipIf(process.getuid?.() === 0)('records an unexpected upload failure without sending its detail to the browser', async () => {
    const { headers, handleUpload, locations } = await startUploads('broken', 1)
    const uploadPath = path.join(process.env.DATA_DIR!, 'tus', locations[0]!.split('/').at(-1)!)
    await fs.promises.chmod(uploadPath, 0o444)
    const { logger } = await import('./logger')
    const error = vi.spyOn(logger, 'error')

    const failed = await handleUpload(
      new Request(`http://print.test${locations[0]}`, {
        method: 'PATCH',
        headers: { ...headers, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0' },
        body: Buffer.alloc(1024),
      }),
    )

    expect([failed.status, await failed.text()]).toEqual([500, 'upload failed'])
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error), event: 'upload_failed' }), 'upload failed')
  })

  it('refuses a requester naming someone else before any bytes arrive', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-requester-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()
    const { app } = await import('./app')
    const instance = await app()
    const adminSignup = await instance.auth.api.signUpEmail({
      body: { email: 'admin@example.com', password: 'password1234', name: 'Admin' },
      returnHeaders: true,
    })
    const { withAuthProvisioning } = await import('./authInvite')
    const created = await withAuthProvisioning(() =>
      instance.auth.api.createUser({
        body: { email: 'member@example.com', password: 'password1234', name: 'Member', role: 'requester' },
        headers: new Headers({ cookie: cookies(adminSignup.headers) }),
      }),
    )
    const farm = await instance.defaultWorkspaceRuntime()
    await farm.repository.addWorkspaceMember(created.user.id, 'member')
    const memberSignin = await instance.auth.api.signInEmail({
      body: { email: 'member@example.com', password: 'password1234' },
      returnHeaders: true,
    })
    const [adminFarm] = await instance.repository.listWorkspaces()
    await instance.setActiveWorkspace(adminFarm!.id, new Headers({ cookie: cookies(memberSignin.headers) }))
    const { handleUpload } = await import('./uploads')
    const create = (cookie: string) =>
      handleUpload(
        new Request('http://print.test/api/upload', {
          method: 'POST',
          headers: {
            cookie,
            origin: 'http://print.test',
            'sec-fetch-site': 'same-origin',
            'tus-resumable': '1.0.0',
            'upload-length': '1024',
            'upload-metadata': metadata({
              filename: 'model.stl',
              name: 'Model',
              quantity: '1',
              requestedPrintType: 'resin',
              contactName: 'Casey Customer',
              contactEmail: 'casey@example.com',
            }),
          },
        }),
      )

    expect((await create(cookies(memberSignin.headers))).status).toBe(403)
    expect((await create(cookies(adminSignup.headers))).status).toBe(201)
  })

  it('removes incomplete TUS data and metadata when the owner account is deleted', async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-tus-delete-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    const { DrizzleRepository } = await import('../db/repository')
    const repository = await DrizzleRepository.open(path.join(process.env.DATA_DIR, 'stlquest.sqlite'))
    await repository.setSetting('storage', { adapter: 'local', root: path.join(temporary, 'prints') })
    await repository.close()

    const { app } = await import('./app')
    const instance = await app()
    const adminSignup = await instance.auth.api.signUpEmail({
      body: { email: 'admin@example.com', password: 'password1234', name: 'Admin' },
      returnHeaders: true,
    })
    const adminHeaders = new Headers({ cookie: cookies(adminSignup.headers) })
    const { withAuthProvisioning } = await import('./authInvite')
    const created = await withAuthProvisioning(() =>
      instance.auth.api.createUser({
        body: { email: 'owner@example.com', password: 'password1234', name: 'Owner', role: 'requester' },
        headers: adminHeaders,
      }),
    )
    const ownerSignin = await instance.auth.api.signInEmail({
      body: { email: 'owner@example.com', password: 'password1234' },
      returnHeaders: true,
    })
    const uploadHeaders = {
      cookie: cookies(ownerSignin.headers),
      origin: 'http://print.test',
      'sec-fetch-site': 'same-origin',
      'tus-resumable': '1.0.0',
    }
    const { handleUpload } = await import('./uploads')
    const createdUpload = await handleUpload(
      new Request('http://print.test/api/upload', {
        method: 'POST',
        headers: {
          ...uploadHeaders,
          'upload-length': '1024',
          'upload-metadata': metadata({
            filename: 'partial.stl',
            name: 'Partial',
            quantity: '1',
            requestedPrintType: 'resin',
          }),
        },
      }),
    )
    const uploadId = createdUpload.headers.get('location')?.split('/').at(-1)
    expect(uploadId).toBeTruthy()
    const tusDirectory = path.join(process.env.DATA_DIR, 'tus')
    expect((await fs.promises.readdir(tusDirectory)).filter((name) => name.startsWith(uploadId!))).not.toHaveLength(0)

    await instance.auth.api.removeUser({ body: { userId: created.user.id }, headers: adminHeaders })

    expect((await fs.promises.readdir(tusDirectory)).filter((name) => name.startsWith(uploadId!))).toHaveLength(0)
    expect(await instance.repository.uploadIdsOwnedBy(created.user.id)).toHaveLength(0)
    expect(await instance.repository.listUsers()).not.toContainEqual(expect.objectContaining({ id: created.user.id }))
  })
})
