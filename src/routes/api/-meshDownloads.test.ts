import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrintRequest } from '../../core/types'

// Both routes hand out the mesh behind a request; for a STEP model that is the STL the asset worker tessellated from it.
const read = vi.fn(async (relativePath: string) => ({ stream: new Blob([relativePath]).stream(), size: relativePath.length }))
let printRequest: PrintRequest | undefined

const context = {
  identity: { id: 'admin', role: 'admin' },
  assets: { read },
  repository: { listInventory: async () => [] },
  service: { getRequest: async () => printRequest },
}

vi.mock('../../server/app', () => ({
  app: async () => ({
    workspace: async () => context,
    slicerLinkWorkspace: async () => ({ ...context, link: { requestId: 'request' } }),
    telemetry: { capture: () => {} },
  }),
  memberSeesOnlyOwnRequests: async () => false,
}))

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>

async function handler(route: Promise<{ Route: { options: { server?: unknown } } }>) {
  return ((await route).Route.options.server as { handlers: { GET: Handler } }).handlers.GET
}

const stepRequest = (meshPath?: string) =>
  ({
    id: 'request',
    number: 7,
    name: 'Bracket',
    fileName: 'bracket.step',
    filePath: 'models/a__bracket.step',
    meshPath,
    quantity: 1,
    ownerUserId: 'admin',
  }) as PrintRequest

beforeEach(() => {
  read.mockClear()
})

describe('model downloads', () => {
  const download = async (query = '') =>
    (await handler(import('./files.$requestId')))({
      request: new Request(`http://localhost/api/files/request${query}`),
      params: { requestId: 'request' },
    })

  it('hands the viewer the STL tessellated from a STEP model, named after the upload', async () => {
    printRequest = stepRequest('meshes/a__bracket.stl')
    const response = await download('?mesh=1')

    expect(read).toHaveBeenCalledWith('meshes/a__bracket.stl')
    expect(response.headers.get('content-type')).toBe('model/stl')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="SQ-7 bracket.stl"')
  })

  it('falls back to the tessellated STL when a STEP model has no preview', async () => {
    printRequest = stepRequest('meshes/a__bracket.stl')
    await download('?preview=1&inline=1')

    expect(read).toHaveBeenCalledWith('meshes/a__bracket.stl')
  })

  it('downloads the original STEP file when no mesh is asked for', async () => {
    printRequest = stepRequest('meshes/a__bracket.stl')
    const response = await download()

    expect(read).toHaveBeenCalledWith('models/a__bracket.step')
    expect(response.headers.get('content-type')).toBe('model/step')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="SQ-7 bracket.step"')
  })

  it('has no mesh to show for a STEP model that is still converting', async () => {
    printRequest = stepRequest()
    const response = await download('?mesh=1')

    expect(response.status).toBe(404)
    expect(read).not.toHaveBeenCalled()
  })
})

describe('slicer links', () => {
  const fetchModel = async () =>
    (await handler(import('./slicer.$payload.$signature')))({
      request: new Request('http://localhost/api/slicer/payload/signature'),
      params: { payload: 'payload', signature: 'signature' },
    })

  it('hands a slicer the STL tessellated from a STEP model, never the STEP file', async () => {
    printRequest = stepRequest('meshes/a__bracket.stl')
    const response = await fetchModel()

    expect(read).toHaveBeenCalledWith('meshes/a__bracket.stl')
    expect(response.headers.get('content-type')).toBe('model/stl')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="SQ-7 bracket.stl"')
  })

  it('hands a slicer a mesh model as it was uploaded', async () => {
    printRequest = { ...stepRequest('meshes/a__bracket.stl'), fileName: 'bracket.3mf', filePath: 'models/a__bracket.3mf' }
    const response = await fetchModel()

    expect(read).toHaveBeenCalledWith('models/a__bracket.3mf')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="SQ-7 bracket.3mf"')
  })

  it('refuses a STEP model that has no tessellated STL yet', async () => {
    printRequest = stepRequest()
    const response = await fetchModel()

    expect(response.status).toBe(404)
    expect(read).not.toHaveBeenCalled()
  })
})
