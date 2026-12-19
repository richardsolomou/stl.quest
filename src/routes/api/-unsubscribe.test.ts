import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const admin = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' as const }
const contact = { name: 'Casey', email: 'casey@example.com' }

describe('unsubscribe endpoint', () => {
  let temporary: string

  beforeEach(async () => {
    temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-unsubscribe-'))
    process.env.DATA_DIR = path.join(temporary, 'data')
    process.env.PRINTS_DIR = path.join(temporary, 'prints')
  })

  afterEach(async () => {
    delete process.env.DATA_DIR
    delete process.env.PRINTS_DIR
    await (await import('../../server/app')).resetApp()
    vi.resetModules()
    await fs.promises.rm(temporary, { recursive: true, force: true })
  })

  async function contactRequest() {
    const { app } = await import('../../server/app')
    const instance = await app()
    const runtime = await instance.defaultWorkspaceRuntime()
    const id = await runtime.repository.createRequest({
      name: 'Bracket',
      quantity: 1,
      ownerUserId: null,
      sourceUrl: 'https://example.com/bracket',
      contact,
    })
    const secret = (await instance.repository.getDeploymentSetting<string>('authSecret'))!
    const workspaceId = (await instance.repository.listWorkspaces())[0]!.id
    const { signUnsubscribeToken } = await import('../../server/stageEmailUnsubscribe')
    return { runtime, id, sign: (email: string, signer = secret) => signUnsubscribeToken(signer, workspaceId, id, email) }
  }

  it('stops the contact’s emails for a link signed for their address', async () => {
    const { runtime, id, sign } = await contactRequest()
    const { unsubscribeResponse } = await import('./unsubscribe.$token')

    const response = await unsubscribeResponse(sign(contact.email))

    expect(response.status).toBe(204)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await runtime.service.getRequest(id))?.contactUnsubscribedAt).toBeTypeOf('number')
  })

  it('refuses a link sent to an address the request no longer has', async () => {
    const { runtime, id, sign } = await contactRequest()
    const { unsubscribeResponse } = await import('./unsubscribe.$token')

    expect((await unsubscribeResponse(sign('old@example.com'))).status).toBe(404)
    expect((await runtime.service.getRequest(id))?.contactUnsubscribedAt).toBeUndefined()
  })

  it('sends a browser that opens the one-click link to the page, without unsubscribing', async () => {
    const { runtime, id, sign } = await contactRequest()
    const token = sign(contact.email)
    const { unsubscribePageRedirect } = await import('./unsubscribe.$token')

    const response = await unsubscribePageRedirect(token)

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(`/unsubscribe/${encodeURIComponent(token)}`)
    expect((await runtime.service.getRequest(id))?.contactUnsubscribedAt).toBeUndefined()
  })

  it('refuses a link this deployment did not sign', async () => {
    const { sign } = await contactRequest()
    const { unsubscribeResponse } = await import('./unsubscribe.$token')

    expect((await unsubscribeResponse(sign(contact.email, 'another-deployment'))).status).toBe(404)
    expect((await unsubscribeResponse('not-a-token')).status).toBe(404)
  })

  it('refuses a link to a request that is gone', async () => {
    const { runtime, id, sign } = await contactRequest()
    const token = sign(contact.email)
    await runtime.repository.deleteRequest(id)
    const { unsubscribeResponse } = await import('./unsubscribe.$token')

    expect((await unsubscribeResponse(token)).status).toBe(404)
  })

  it('lets an admin see the contact unsubscribed', async () => {
    const { runtime, sign } = await contactRequest()
    const { unsubscribeResponse } = await import('./unsubscribe.$token')
    await unsubscribeResponse(sign(contact.email))

    const [request] = (await runtime.service.listRequests(admin)).requests
    expect(request?.contactUnsubscribedAt).toBeTypeOf('number')
  })
})
