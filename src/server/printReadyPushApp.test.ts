import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type App = Awaited<ReturnType<typeof import('./app').app>>

const ORIGIN = 'http://localhost'
const PHONE = 'ExponentPushToken[phone]'
const EXPO_SEND = 'https://exp.host/--/api/v2/push/send'

let temporary: string
let instance: App
let expoRequests: { url: string; authorization: string | null; body: unknown }[]

beforeEach(async () => {
  temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-print-ready-push-app-'))
  process.env.DATA_DIR = path.join(temporary, 'data')
  process.env.PRINTS_DIR = path.join(temporary, 'prints')
  process.env.EXPO_PUSH_ACCESS_TOKEN = 'expo-access-token'
  expoRequests = []
  // Answers only Expo; every other request goes out as usual.
  const passThrough = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('https://exp.host/')) return await passThrough(input, init)
    const body = JSON.parse(init?.body as string) as { to: string }[]
    expoRequests.push({ url, authorization: new Headers(init?.headers).get('authorization'), body })
    return Response.json({ data: url === EXPO_SEND ? body.map((_, index) => ({ status: 'ok', id: `ticket-${index}` })) : {} })
  })
  instance = await (await import('./app')).app()
})

afterEach(async () => {
  delete process.env.DATA_DIR
  delete process.env.PRINTS_DIR
  delete process.env.EXPO_PUSH_ACCESS_TOKEN
  await (await import('./app')).resetApp()
  vi.unstubAllGlobals()
  vi.resetModules()
  await fs.promises.rm(temporary, { recursive: true, force: true })
})

async function signUp(email: string) {
  const signup = await instance.auth.api.signUpEmail({ body: { email, password: 'password1234', name: email }, returnHeaders: true })
  const cookies = new Map(
    signup.headers.getSetCookie().map((cookie) => cookie.split(';')[0]!.split(/=(.*)/s).slice(0, 2) as [string, string]),
  )
  return new Headers({ cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') })
}

describe('print-ready push in the running app', () => {
  it('pushes to the requester’s phone through Expo once the deployment has an access token', async () => {
    const adminHeaders = await signUp('admin@example.com')
    const requesterHeaders = await signUp('requester@example.com')
    const admin = { ...(await instance.requireIdentity(adminHeaders)), role: 'admin' as const }
    const requester = await instance.requireIdentity(requesterHeaders)
    const workspace = await instance.createWorkspace(adminHeaders, 'Print lab')
    await instance.setActiveWorkspace(workspace.id, adminHeaders)
    const runtime = await instance.workspace(adminHeaders)
    await runtime.repository.addWorkspaceMember(requester.id, 'member')
    const { registerPushDeviceRequest } = await import('./pushDevices')
    const registration = new Request(`${ORIGIN}/_serverFn/push-device`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: requesterHeaders.get('cookie') ?? '' },
    })
    await registerPushDeviceRequest(registration, PHONE)
    const id = await runtime.repository.createRequest({
      name: 'Bracket',
      quantity: 1,
      ownerUserId: requester.id,
      sourceUrl: 'https://example.com/model',
    })

    await runtime.service.moveCopiesBatch([{ id, from: 'todo', to: 'done', count: 1 }], admin)

    await vi.waitFor(() => expect(expoRequests.filter(({ url }) => url === EXPO_SEND)).toHaveLength(1))
    expect(expoRequests[0]).toMatchObject({
      authorization: 'Bearer expo-access-token',
      body: [expect.objectContaining({ to: PHONE, title: 'Your print is ready', data: { path: `/?workspace=${workspace.id}` } })],
    })
  })
})
