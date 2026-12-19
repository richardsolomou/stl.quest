import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_PUSH_TOKEN_LENGTH, PUSH_DEVICES_PER_USER } from '../core/pushDevices'
import { session } from '../db/schema'

type App = Awaited<ReturnType<typeof import('./app').app>>

const ORIGIN = 'http://localhost'

let temporary: string
let instance: App

beforeEach(async () => {
  temporary = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-push-devices-'))
  process.env.DATA_DIR = path.join(temporary, 'data')
  process.env.PRINTS_DIR = path.join(temporary, 'prints')
  instance = await (await import('./app')).app()
})

afterEach(async () => {
  delete process.env.DATA_DIR
  delete process.env.PRINTS_DIR
  await (await import('./app')).resetApp()
  vi.resetModules()
  await fs.promises.rm(temporary, { recursive: true, force: true })
})

async function signUp(email: string) {
  const signup = await instance.auth.api.signUpEmail({ body: { email, password: 'password1234', name: email }, returnHeaders: true })
  return cookiesOf(signup.headers)
}

async function signIn(email: string) {
  const signin = await instance.auth.api.signInEmail({ body: { email, password: 'password1234' }, returnHeaders: true })
  return cookiesOf(signin.headers)
}

/** The cookies a browser keeps from these responses: a later cookie of the same name replaces an earlier one. */
function cookiesOf(headers: Headers) {
  const cookies = new Map(headers.getSetCookie().map((cookie) => cookie.split(';')[0]!.split(/=(.*)/s).slice(0, 2) as [string, string]))
  return new Headers({ cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') })
}

function deviceRequest(headers: Headers, origin = ORIGIN) {
  return new Request(`${ORIGIN}/_serverFn/push-device`, { method: 'POST', headers: { origin, cookie: headers.get('cookie') ?? '' } })
}

async function userId(headers: Headers) {
  return (await instance.requireIdentity(headers)).id
}

async function register(headers: Headers, token: string, origin?: string) {
  const { registerPushDeviceRequest } = await import('./pushDevices')
  return await registerPushDeviceRequest(deviceRequest(headers, origin), token)
}

async function unregister(headers: Headers, token: string) {
  const { unregisterPushDeviceRequest } = await import('./pushDevices')
  return await unregisterPushDeviceRequest(deviceRequest(headers), token)
}

describe('push devices', () => {
  it('sends a registered device the notifications of the account signed in on it', async () => {
    const headers = await signUp('maker@example.com')

    await register(headers, 'ExponentPushToken[phone]')

    expect(await instance.repository.pushTokens(await userId(headers))).toEqual(['ExponentPushToken[phone]'])
  })

  it('moves a device to the account that registered it last', async () => {
    const first = await signUp('first@example.com')
    const second = await signUp('second@example.com')

    await register(first, 'ExponentPushToken[shared]')
    await register(second, 'ExponentPushToken[shared]')

    expect(await instance.repository.pushTokens(await userId(first))).toEqual([])
    expect(await instance.repository.pushTokens(await userId(second))).toEqual(['ExponentPushToken[shared]'])
  })

  it('forgets the device seen longest ago once an account has too many', async () => {
    const headers = await signUp('maker@example.com')
    const owner = await userId(headers)
    const sessionId = (await instance.repository.database.select({ id: session.id }).from(session).where(eq(session.userId, owner)).get())!
      .id
    const tokens = Array.from({ length: PUSH_DEVICES_PER_USER + 1 }, (_unused, index) => `ExponentPushToken[device-${index}]`)

    const seen = (token: string, at: number) => instance.repository.registerPushDevice({ token, userId: owner, sessionId }, at)
    for (const [index, token] of tokens.slice(0, -1).entries()) await seen(token, index + 1)
    await seen(tokens[0]!, PUSH_DEVICES_PER_USER + 1)

    await seen(tokens.at(-1)!, PUSH_DEVICES_PER_USER + 2)

    expect(new Set(await instance.repository.pushTokens(owner))).toEqual(new Set([tokens[0], ...tokens.slice(2)]))
  })

  it('lets an account remove only its own devices', async () => {
    const owner = await signUp('owner@example.com')
    const other = await signUp('other@example.com')
    await register(owner, 'ExponentPushToken[owner]')
    await register(other, 'ExponentPushToken[other]')

    await unregister(owner, 'ExponentPushToken[other]')
    await unregister(owner, 'ExponentPushToken[owner]')

    expect(await instance.repository.pushTokens(await userId(owner))).toEqual([])
    expect(await instance.repository.pushTokens(await userId(other))).toEqual(['ExponentPushToken[other]'])
  })

  it('stops sending to a device once its session signs out, keeping the account’s other sessions', async () => {
    const phone = await signUp('maker@example.com')
    const tablet = await signIn('maker@example.com')
    await register(phone, 'ExponentPushToken[phone]')
    await register(tablet, 'ExponentPushToken[tablet]')
    const owner = await userId(tablet)

    await instance.auth.api.signOut({ headers: phone })

    expect(await instance.repository.pushTokens(owner)).toEqual(['ExponentPushToken[tablet]'])
  })

  it('forgets an account’s devices when the account is deleted', async () => {
    const admin = await signUp('admin@example.com')
    const maker = await signUp('maker@example.com')
    await register(maker, 'ExponentPushToken[maker]')
    const makerId = await userId(maker)

    await instance.deleteAccount(admin, makerId)

    expect(await instance.repository.pushTokens(makerId)).toEqual([])
  })

  it('refuses to register a device without a session', async () => {
    await expect(register(new Headers(), 'ExponentPushToken[phone]')).rejects.toThrow('unauthenticated')
  })

  it('refuses a registration sent from another site', async () => {
    const headers = await signUp('maker@example.com')

    await expect(register(headers, 'ExponentPushToken[phone]', 'https://evil.example.com')).rejects.toThrow('cross-origin')
    expect(await instance.repository.pushTokens(await userId(headers))).toEqual([])
  })

  it('keeps an impersonating administrator’s device off the impersonated account', async () => {
    const admin = await signUp('admin@example.com')
    const maker = await signUp('maker@example.com')
    const makerId = await userId(maker)
    const impersonated = await instance.auth.api.impersonateUser({ body: { userId: makerId }, headers: admin, returnHeaders: true })
    const asMaker = cookiesOf(impersonated.headers)

    await expect(register(asMaker, 'ExponentPushToken[admin-phone]')).rejects.toThrow('forbidden')
    expect(await instance.repository.pushTokens(makerId)).toEqual([])
  })

  it('keeps an impersonating administrator from turning off the impersonated account’s device', async () => {
    const admin = await signUp('admin@example.com')
    const maker = await signUp('maker@example.com')
    await register(maker, 'ExponentPushToken[maker-phone]')
    const makerId = await userId(maker)
    const impersonated = await instance.auth.api.impersonateUser({ body: { userId: makerId }, headers: admin, returnHeaders: true })
    const asMaker = cookiesOf(impersonated.headers)

    await expect(unregister(asMaker, 'ExponentPushToken[maker-phone]')).rejects.toThrow('forbidden')
    expect(await instance.repository.pushTokens(makerId)).toEqual(['ExponentPushToken[maker-phone]'])
  })
})

describe('push device tokens', () => {
  it('accepts only Expo push tokens of a sane length', async () => {
    const { pushDeviceSchema } = await import('./schemas')
    const accepts = (token: string) => pushDeviceSchema.safeParse({ token }).success

    expect(accepts('ExponentPushToken[abc-123_XYZ]')).toBe(true)
    expect(accepts('ExpoPushToken[abc-123_XYZ]')).toBe(true)
    expect(accepts('ExponentPushToken[]')).toBe(false)
    expect(accepts('ExponentPushToken[a b]')).toBe(false)
    expect(accepts('apns:abc')).toBe(false)
    expect(accepts(`ExponentPushToken[${'a'.repeat(MAX_PUSH_TOKEN_LENGTH)}]`)).toBe(false)
  })
})
