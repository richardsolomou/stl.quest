import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrintRequest } from '../core/types'

// The server function's own handler, without TanStack's transport: each builder step returns the builder, and
// `handler` hands back the function it was given.
vi.mock('@tanstack/react-start', async (importOriginal) => {
  const builder = (): unknown =>
    new Proxy({}, { get: (_, key) => (key === 'then' ? undefined : key === 'handler' ? (handler: unknown) => handler : () => builder()) })
  return { ...(await importOriginal<object>()), createServerFn: builder }
})

let printRequest: PrintRequest | undefined
const signSlicerLink = vi.fn(() => '/api/slicer/payload/signature')
const context = {
  workspace: { id: 'workspace' },
  identity: { id: 'admin', role: 'admin' },
  repository: { listInventory: async () => [] },
  service: { getRequest: async () => printRequest },
}

vi.mock('./workspaceRpc', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  workspaceMutation: (_slug: string, action: (context: unknown) => unknown) => action(context),
}))

vi.mock('./app', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  app: async () => ({ telemetry: { capture: () => {} }, signSlicerLink }),
}))

type CreateSlicerLink = (input: { data: { workspaceSlug: string; requestId: string; slicer: string } }) => Promise<{ path: string }>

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

describe('createSlicerLink', () => {
  const createLink = async () =>
    ((await import('./fns')).createSlicerLink as unknown as CreateSlicerLink)({
      data: { workspaceSlug: 'workspace', requestId: 'request', slicer: 'orcaslicer' },
    })

  beforeEach(() => {
    signSlicerLink.mockClear()
  })

  it('refuses a slicer link to a STEP model until its STL is ready, instead of a link that fails in the slicer', async () => {
    printRequest = stepRequest()
    const refusal = await createLink().catch((error: unknown) => error)

    expect(refusal).toBeInstanceOf(Response)
    expect((refusal as Response).status).toBe(409)
    expect(signSlicerLink).not.toHaveBeenCalled()
  })

  it('signs a slicer link to a STEP model once its STL is ready', async () => {
    printRequest = stepRequest('meshes/a__bracket.stl')

    await expect(createLink()).resolves.toEqual({ path: '/api/slicer/payload/signature' })
    expect(signSlicerLink).toHaveBeenCalledWith({ workspaceId: 'workspace', requestId: 'request', userId: 'admin' })
  })
})
