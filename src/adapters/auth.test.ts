import { describe, expect, it } from 'vitest'
import { resolveAuthAdapterConfig } from './auth'

describe('auth adapter configuration', () => {
  it('defaults to password authentication', () => {
    expect(resolveAuthAdapterConfig(undefined, {})).toEqual({
      password: true,
      passwordReset: true,
      socialProviders: [],
      oidcAllowSignup: true,
      oidcAllowSignupSource: 'database',
    })
  })

  it('enables configured social providers', () => {
    expect(
      resolveAuthAdapterConfig(undefined, {
        AUTH_PASSWORD_ENABLED: 'false',
        AUTH_GOOGLE_CLIENT_ID: 'google-id',
        AUTH_GOOGLE_CLIENT_SECRET: 'google-secret',
      }),
    ).toMatchObject({ password: false, socialProviders: ['google'], google: { clientId: 'google-id', clientSecret: 'google-secret' } })
  })

  it('rejects incomplete or empty authentication configuration', () => {
    expect(() => resolveAuthAdapterConfig(undefined, { AUTH_GOOGLE_CLIENT_ID: 'google-id' })).toThrow(/configured together/)
    expect(() => resolveAuthAdapterConfig(undefined, { AUTH_PASSWORD_ENABLED: 'false' })).toThrow(/at least one social provider/)
  })

  it('offers Sign in with Apple only once its Services ID, team, key ID, and private key are all set', () => {
    const apple = {
      AUTH_APPLE_CLIENT_ID: 'quest.stl.web',
      AUTH_APPLE_TEAM_ID: 'abcde12345',
      AUTH_APPLE_KEY_ID: 'KEY1234567',
      AUTH_APPLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nkey\\n-----END PRIVATE KEY-----',
    }

    expect(resolveAuthAdapterConfig(undefined, {}).socialProviders).not.toContain('apple')
    expect(resolveAuthAdapterConfig(undefined, apple)).toMatchObject({
      socialProviders: ['apple'],
      apple: {
        enabled: true,
        clientId: 'quest.stl.web',
        teamId: 'ABCDE12345',
        keyId: 'KEY1234567',
        clientSecret: apple.AUTH_APPLE_PRIVATE_KEY,
      },
    })
    expect(resolveAuthAdapterConfig(undefined, { ...apple, AUTH_APPLE_ENABLED: 'false' }).socialProviders).toEqual([])
    for (const missing of Object.keys(apple)) {
      expect(() => resolveAuthAdapterConfig(undefined, { ...apple, [missing]: '' })).toThrow(/AUTH_APPLE_/)
    }
    // The hosted app links' team ID names the iOS app, not a sign-in provider.
    expect(resolveAuthAdapterConfig(undefined, { STLQUEST_HOSTED_APPLE_TEAM_ID: 'ABCDE12345' }).socialProviders).toEqual([])
  })

  it('offers a stored Apple provider only while it is enabled', () => {
    const apple = { clientId: 'quest.stl.web', clientSecret: 'private-key', teamId: 'ABCDE12345', keyId: 'KEY1234567' }

    expect(resolveAuthAdapterConfig({ passwordEnabled: true, apple: { ...apple, enabled: false } }, {}).socialProviders).toEqual([])
    expect(resolveAuthAdapterConfig({ passwordEnabled: true, apple: { ...apple, enabled: true } }, {}).socialProviders).toEqual(['apple'])
  })

  it('configures OpenID Connect from the environment', () => {
    expect(
      resolveAuthAdapterConfig(undefined, {
        AUTH_OIDC_ISSUER: 'https://auth.example.com/application/o/stlquest/',
        AUTH_OIDC_CLIENT_ID: 'oidc-id',
        AUTH_OIDC_CLIENT_SECRET: 'oidc-secret',
        AUTH_OIDC_NAME: 'Authentik',
      }),
    ).toMatchObject({
      socialProviders: ['oidc'],
      oidcName: 'Authentik',
      oidc: {
        enabled: true,
        clientId: 'oidc-id',
        issuer: 'https://auth.example.com/application/o/stlquest',
        scopes: ['openid', 'email', 'profile'],
        name: 'Authentik',
      },
    })
    expect(() => resolveAuthAdapterConfig(undefined, { AUTH_OIDC_CLIENT_ID: 'oidc-id', AUTH_OIDC_CLIENT_SECRET: 'oidc-secret' })).toThrow(
      /AUTH_OIDC_ISSUER/,
    )
  })

  it.each([undefined, 'true', 'false'])('controls stored OIDC account creation with %s', (value) => {
    const stored = {
      passwordEnabled: true,
      oidc: { enabled: true, clientId: 'id', clientSecret: 'secret', issuer: 'https://id.example.com', scopes: ['openid'], name: 'SSO' },
    }
    expect(resolveAuthAdapterConfig(stored, { AUTH_OIDC_ALLOW_SIGNUP: value }).oidcAllowSignup).toBe(value !== 'false')
  })

  it.each([undefined, '', 'true', 'false'])('preserves the stored OIDC account creation preference with override %s', (override) => {
    const stored = {
      passwordEnabled: true,
      oidc: {
        enabled: true,
        clientId: 'id',
        clientSecret: 'secret',
        issuer: 'https://id.example.com',
        scopes: ['openid'],
        name: 'SSO',
        allowSignup: false,
      },
    }
    expect(resolveAuthAdapterConfig(stored, { AUTH_OIDC_ALLOW_SIGNUP: override }).oidcAllowSignup).toBe(override === 'true')
  })

  it('ignores the stored OIDC account creation preference for an environment-configured provider', () => {
    const stored = {
      passwordEnabled: true,
      oidc: {
        enabled: true,
        clientId: 'id',
        clientSecret: 'secret',
        issuer: 'https://id.example.com',
        scopes: ['openid'],
        name: 'SSO',
        allowSignup: false,
      },
    }
    const environment = {
      AUTH_OIDC_CLIENT_ID: 'env-id',
      AUTH_OIDC_CLIENT_SECRET: 'env-secret',
      AUTH_OIDC_ISSUER: 'https://env.example.com',
    }
    expect(resolveAuthAdapterConfig(stored, environment).oidcAllowSignup).toBe(true)
  })

  it('uses database settings unless environment variables override them', () => {
    const stored = {
      passwordEnabled: false,
      google: { enabled: true, clientId: 'stored-id', clientSecret: 'stored-secret' },
    }
    expect(resolveAuthAdapterConfig(stored, {})).toMatchObject({ password: false, google: stored.google })
    expect(resolveAuthAdapterConfig(stored, { AUTH_PASSWORD_RECOVERY: 'true' })).toMatchObject({ password: true })
  })
})
