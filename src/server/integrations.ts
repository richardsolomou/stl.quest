import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AuthAdapterConfig,
  CloudStorageProvider,
  IntegrationConfig,
  PublicIntegrationConfig,
  PublicSmtpConfig,
  PublicSocialProviderConfig,
  SocialAuthProvider,
  SmtpEmailConfig,
} from '../core/auth'
import { socialProviderSetByEnvironment } from '../adapters/auth'
import { environmentFlag } from '../adapters/environment'
import { postHogEmailConfig } from '../adapters/postHogEmailConfig'
import { CLOUD_STORAGE_APP_KEYS, CLOUD_STORAGE_PROVIDERS, oidcDiscoveryUrl, oidcIssuerMatches, SOCIAL_AUTH_PROVIDERS } from '../core/auth'
import { serverMessages } from './locale'
import { appPath } from '../basePath'

const SETTING_KEY = 'integrations'
const KEY_BYTES = 32

export type EncryptedSetting = { version: 1; iv: string; tag: string; ciphertext: string }
export type SettingStore = {
  getSetting<T>(key: string): Promise<T | undefined>
  setSetting(key: string, value: unknown): Promise<void>
}

function encryptionKey(environment: NodeJS.ProcessEnv = process.env) {
  const configured = environment.INTEGRATIONS_ENCRYPTION_KEY?.trim()
  if (configured) {
    const key = Buffer.from(configured, 'base64url')
    if (key.length !== KEY_BYTES) throw new Error('INTEGRATIONS_ENCRYPTION_KEY must be a base64url-encoded 32-byte key')
    return key
  }
  const file = path.join(path.resolve(environment.DATA_DIR ?? '/data'), 'integration-secrets.key')
  try {
    const key = fs.readFileSync(file)
    if (key.length !== KEY_BYTES) throw new Error(`${file} must contain exactly ${KEY_BYTES} bytes`)
    return key
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const key = crypto.randomBytes(KEY_BYTES)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, key, { mode: 0o600, flag: 'wx' })
    return key
  }
}

export function encryptSetting(value: unknown, environment: NodeJS.ProcessEnv = process.env): EncryptedSetting {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(environment), iv)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return {
    version: 1,
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  }
}

export function decryptSetting<T>(setting: EncryptedSetting, environment: NodeJS.ProcessEnv = process.env): T {
  if (setting.version !== 1) throw new Error('unsupported integration settings version')
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(environment), Buffer.from(setting.iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(setting.tag, 'base64url'))
  const plaintext = Buffer.concat([decipher.update(Buffer.from(setting.ciphertext, 'base64url')), decipher.final()])
  return JSON.parse(plaintext.toString('utf8')) as T
}

export async function getStoredIntegrationConfig(
  repository: SettingStore,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<IntegrationConfig | undefined> {
  const setting = await repository.getSetting<EncryptedSetting>(SETTING_KEY)
  return setting ? decryptSetting<IntegrationConfig>(setting, environment) : undefined
}

export async function setStoredIntegrationConfig(
  repository: SettingStore,
  config: IntegrationConfig,
  environment: NodeJS.ProcessEnv = process.env,
) {
  await repository.setSetting(SETTING_KEY, encryptSetting(config, environment))
}

/** The stored integration settings, or the default of password sign-in with nothing else configured. */
export async function integrationConfig(repository: SettingStore): Promise<IntegrationConfig> {
  return (await getStoredIntegrationConfig(repository)) ?? { passwordEnabled: true }
}

export const OIDC_DISCOVERY_TIMEOUT_MS = 5_000

export async function oidcDiscoveryProblem(issuer: string, timeoutMs = OIDC_DISCOVERY_TIMEOUT_MS) {
  let discovery: Record<string, unknown> | undefined
  try {
    const response = await fetch(oidcDiscoveryUrl(issuer), { signal: AbortSignal.timeout(timeoutMs) })
    if (response.ok) discovery = (await response.json()) as Record<string, unknown>
  } catch {}
  if (
    !discovery ||
    !['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri'].every((field) => typeof discovery[field] === 'string')
  ) {
    return serverMessages().server.auth.oidcDiscoveryUnavailable
  }
  if (!oidcIssuerMatches(issuer, discovery.issuer)) {
    return serverMessages().server.auth.oidcIssuerMismatch(String(discovery.issuer).slice(0, 500), issuer)
  }
  return undefined
}

function providerSource(provider: SocialAuthProvider, environment: NodeJS.ProcessEnv) {
  return socialProviderSetByEnvironment(provider, environment) ? 'environment' : 'database'
}

function publicProvider(
  provider: SocialAuthProvider,
  stored: IntegrationConfig | undefined,
  effective: AuthAdapterConfig,
  environment: NodeJS.ProcessEnv,
): PublicSocialProviderConfig {
  const config = effective[provider]
  const oidc = provider === 'oidc' ? effective.oidc : undefined
  return {
    configured: config !== undefined,
    enabled: effective.socialProviders.includes(provider),
    linked: false,
    clientId: config?.clientId ?? '',
    secretConfigured: Boolean(config?.clientSecret),
    source: providerSource(provider, environment),
    ...(provider === 'oidc'
      ? {
          allowSignup: effective.oidcAllowSignup !== false,
          allowSignupSource: effective.oidcAllowSignupSource ?? 'database',
        }
      : {}),
    ...(oidc ? { issuer: oidc.issuer, scopes: oidc.scopes, name: oidc.name } : {}),
    ...(provider === 'apple' ? { teamId: effective.apple?.teamId ?? '', keyId: effective.apple?.keyId ?? '' } : {}),
  }
}

function publicCloudStorageApp(provider: CloudStorageProvider, stored: IntegrationConfig | undefined, origin: string) {
  const app = stored?.[CLOUD_STORAGE_APP_KEYS[provider]]
  return {
    configured: Boolean(app?.clientId && app.clientSecret),
    enabled: Boolean(app?.clientId && app.clientSecret && app.enabled !== false),
    clientId: app?.clientId ?? '',
    secretConfigured: Boolean(app?.clientSecret),
    callbackUrl: `${origin}${appPath(`/api/storage/${provider}/callback`)}`,
  }
}

/** The SMTP fields safe to show an admin; the password only reports whether one is stored. */
export function publicSmtpConfig(smtp: SmtpEmailConfig | undefined, source: 'database' | 'environment' = 'database'): PublicSmtpConfig {
  return {
    configured: smtp !== undefined,
    from: smtp?.from ?? '',
    source: smtp ? source : undefined,
    testedAt: source === 'environment' ? undefined : smtp?.testedAt,
    host: smtp?.host ?? '',
    port: smtp?.port ?? 587,
    secure: smtp?.secure ?? false,
    user: smtp?.user,
    passwordConfigured: Boolean(smtp?.password),
  }
}

export function publicIntegrationConfig(
  stored: IntegrationConfig | undefined,
  auth: AuthAdapterConfig,
  smtp: SmtpEmailConfig | undefined,
  origin: string,
  environment: NodeJS.ProcessEnv = process.env,
): PublicIntegrationConfig {
  const passwordForcedByRecovery = environmentFlag(environment.AUTH_PASSWORD_RECOVERY)
  const environmentSmtp = Boolean(environment.SMTP_HOST?.trim())
  const postHogEmail = postHogEmailConfig(environment)
  return {
    origin,
    passwordEnabled: auth.password,
    passwordForcedByRecovery,
    passwordSource: passwordForcedByRecovery || environment.AUTH_PASSWORD_ENABLED !== undefined ? 'environment' : 'database',
    providers: Object.fromEntries(
      SOCIAL_AUTH_PROVIDERS.map((provider) => [provider, publicProvider(provider, stored, auth, environment)]),
    ) as PublicIntegrationConfig['providers'],
    cloudStorage: Object.fromEntries(
      CLOUD_STORAGE_PROVIDERS.map((provider) => [provider, publicCloudStorageApp(provider, stored, origin)]),
    ) as PublicIntegrationConfig['cloudStorage'],
    smtp: postHogEmail
      ? { ...publicSmtpConfig(undefined), configured: true, from: postHogEmail.from, source: 'environment' }
      : publicSmtpConfig(smtp, environmentSmtp ? 'environment' : 'database'),
  }
}
