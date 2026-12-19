import { createPublicKey, generateKeyPairSync } from 'node:crypto'
import { exportPKCS8, exportJWK, generateKeyPair, decodeJwt, decodeProtectedHeader, jwtVerify, SignJWT } from 'jose'
import { describe, expect, it, vi } from 'vitest'
import { appleClientSecret, appleNotificationResponse, revokeAppleToken, type AppleAccountEvent } from './appleAuth'

async function signingKey() {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  return await exportPKCS8(privateKey)
}

async function appleConfig() {
  return { enabled: true, clientId: 'quest.stl.web', clientSecret: await signingKey(), teamId: 'ABCDE12345', keyId: 'KEY1234567' }
}

/** Plays Apple's notification signer: an RS256 key and a notification body signed with it. */
async function notifier() {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true })
  const notification = async (claims: Record<string, unknown>, audience = 'quest.stl.web', issuer = 'https://appleid.apple.com') =>
    new Request('https://example.com/api/apple-notifications', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        payload: await new SignJWT({ jti: 'notification-1', ...claims })
          .setProtectedHeader({ alg: 'RS256', kid: 'apple' })
          .setIssuer(issuer)
          .setAudience(audience)
          .setIssuedAt()
          .sign(privateKey),
      }),
    })
  return { notification, key: publicKey, jwk: await exportJWK(publicKey) }
}

describe('Sign in with Apple', () => {
  it('signs the client secret Apple asks for with the team’s key', async () => {
    const config = await appleConfig()

    const secret = appleClientSecret(config)

    expect(decodeProtectedHeader(secret)).toMatchObject({ alg: 'ES256', kid: 'KEY1234567' })
    const { payload: claims } = await jwtVerify(secret, createPublicKey(config.clientSecret), {
      algorithms: ['ES256'],
      issuer: 'ABCDE12345',
      subject: 'quest.stl.web',
      audience: 'https://appleid.apple.com',
    })
    // Apple refuses a client secret that lives longer than six months.
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(15_777_000)
  })

  it('accepts a private key pasted on one line or with escaped line breaks, and only a P-256 key', async () => {
    const config = await appleConfig()
    const oneLine = config.clientSecret.replaceAll('\n', '')
    const escaped = config.clientSecret.replaceAll('\n', '\\n')
    const otherCurve = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ format: 'pem', type: 'pkcs8' })

    expect(appleClientSecret({ ...config, clientSecret: oneLine })).toEqual(expect.any(String))
    expect(appleClientSecret({ ...config, clientSecret: escaped })).toEqual(expect.any(String))
    expect(() => appleClientSecret({ ...config, clientSecret: 'not a key' })).toThrow()
    expect(() => appleClientSecret({ ...config, clientSecret: otherCurve })).toThrow()
  })

  it('revokes a token with a fresh client secret and fails unless Apple confirms', async () => {
    const config = await appleConfig()
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 200 }))

    await revokeAppleToken(config, { token: 'refresh-token', type: 'refresh_token' }, fetcher)

    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('https://appleid.apple.com/auth/revoke')
    const body = new URLSearchParams(init?.body as URLSearchParams)
    expect(Object.fromEntries(body)).toMatchObject({ client_id: 'quest.stl.web', token: 'refresh-token', token_type_hint: 'refresh_token' })
    expect(decodeJwt(body.get('client_secret')!)).toMatchObject({ sub: 'quest.stl.web' })

    const refused = vi.fn(async () => Response.json({ error: 'invalid_client' }, { status: 400 }))
    await expect(revokeAppleToken(config, { token: 'refresh-token', type: 'refresh_token' }, refused)).rejects.toThrow(/HTTP 400/)
    const unavailable = vi.fn(async () => new Response('unavailable', { status: 503 }))
    await expect(revokeAppleToken(config, { token: 'refresh-token', type: 'refresh_token' }, unavailable)).rejects.toThrow(/HTTP 503/)
  })

  it('answers that Apple no longer knows a token it refuses as not this client’s, so a retry could never confirm it', async () => {
    const config = await appleConfig()
    const unknown = vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    const confirmed = vi.fn(async () => new Response(null, { status: 200 }))

    await expect(revokeAppleToken(config, { token: 'old-token', type: 'refresh_token' }, unknown)).resolves.toBe('unknown-token')
    await expect(revokeAppleToken(config, { token: 'refresh-token', type: 'refresh_token' }, confirmed)).resolves.toBe('revoked')
  })

  it('hands on a verified consent-revoked notification, sent as Apple encodes its events', async () => {
    const { notification, key } = await notifier()
    const handle = vi.fn(async (_event: AppleAccountEvent) => {})
    const events = { type: 'consent-revoked', sub: 'apple-subject', event_time: 1_766_000_000 }

    const encoded = await appleNotificationResponse(await notification({ events: JSON.stringify(events) }), handle, ['quest.stl.web'], key)
    const object = await appleNotificationResponse(await notification({ events }), handle, ['quest.stl.web'], key)

    expect([encoded.status, object.status]).toEqual([204, 204])
    expect(encoded.headers.get('cache-control')).toBe('no-store')
    expect(handle.mock.calls).toEqual([
      [{ type: 'consent-revoked', sub: 'apple-subject' }],
      [{ type: 'consent-revoked', sub: 'apple-subject' }],
    ])
  })

  it('names account deletion the same whether Apple calls it account-delete or account-deleted', async () => {
    const { notification, key } = await notifier()
    const handle = vi.fn(async (_event: AppleAccountEvent) => {})

    for (const type of ['account-delete', 'account-deleted', 'email-disabled']) {
      const response = await appleNotificationResponse(
        await notification({ events: JSON.stringify({ type, sub: 'apple-subject' }) }),
        handle,
        ['quest.stl.web'],
        key,
      )
      expect(response.status).toBe(204)
    }

    expect(handle.mock.calls.map(([event]) => event)).toEqual([
      { type: 'account-deleted', sub: 'apple-subject' },
      { type: 'account-deleted', sub: 'apple-subject' },
      { type: 'email-disabled', sub: 'apple-subject' },
    ])
  })

  it('acknowledges an event type Apple adds later without acting on it', async () => {
    const { notification, key } = await notifier()
    const handle = vi.fn(async (_event: AppleAccountEvent) => {})

    const response = await appleNotificationResponse(
      await notification({ events: JSON.stringify({ type: 'something-new', sub: 'apple-subject' }) }),
      handle,
      ['quest.stl.web'],
      key,
    )

    expect(response.status).toBe(204)
    expect(handle).not.toHaveBeenCalled()
  })

  it('refuses a notification it cannot verify as Apple’s, for this app', async () => {
    const { notification, key } = await notifier()
    const forger = await notifier()
    const handle = vi.fn(async (_event: AppleAccountEvent) => {})
    const events = JSON.stringify({ type: 'consent-revoked', sub: 'apple-subject' })

    const forged = await appleNotificationResponse(await forger.notification({ events }), handle, ['quest.stl.web'], key)
    const otherApp = await appleNotificationResponse(await notification({ events }, 'com.example.other'), handle, ['quest.stl.web'], key)
    const otherIssuer = await appleNotificationResponse(
      await notification({ events }, 'quest.stl.web', 'https://example.com'),
      handle,
      ['quest.stl.web'],
      key,
    )
    const malformed = await appleNotificationResponse(
      new Request('https://example.com/api/apple-notifications', { method: 'POST', body: 'not json' }),
      handle,
      ['quest.stl.web'],
      key,
    )

    expect([forged.status, otherApp.status, otherIssuer.status, malformed.status]).toEqual([400, 400, 400, 400])
    expect(handle).not.toHaveBeenCalled()
  })

  it('refuses an oversized notification before reading it all', async () => {
    const { key } = await notifier()
    const handle = vi.fn(async (_event: AppleAccountEvent) => {})
    const request = new Request('https://example.com/api/apple-notifications', {
      method: 'POST',
      body: JSON.stringify({ payload: 'x'.repeat(64 * 1024) }),
    })

    expect((await appleNotificationResponse(request, handle, ['quest.stl.web'], key)).status).toBe(413)
    expect(handle).not.toHaveBeenCalled()
  })

  it('stays inert until Apple is configured', async () => {
    const { notification, key } = await notifier()
    const handle = vi.fn(async (_event: AppleAccountEvent) => {})

    const response = await appleNotificationResponse(
      await notification({ events: JSON.stringify({ type: 'consent-revoked', sub: 'apple-subject' }) }),
      handle,
      [],
      key,
    )

    expect(response.status).toBe(404)
    expect(handle).not.toHaveBeenCalled()
  })
})
