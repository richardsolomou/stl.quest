import { classifySignInFailure } from './authFailures'
import { errorMessage } from './error'
import type { Messages } from './i18n'
import type { StorageConfig } from './types'
import type { SocialAuthProvider } from './socialAuthProviders'

export { SOCIAL_AUTH_PROVIDERS, type SocialAuthProvider } from './socialAuthProviders'
export const SOCIAL_AUTH_PROVIDER_NAMES = { apple: 'Apple', google: 'Google', discord: 'Discord', oidc: 'SSO' } as const satisfies Record<
  SocialAuthProvider,
  string
>

export function socialProviderName(provider: SocialAuthProvider, oidcName?: string) {
  return (provider === 'oidc' && oidcName) || SOCIAL_AUTH_PROVIDER_NAMES[provider]
}

export const OIDC_DEFAULT_SCOPES = ['openid', 'email', 'profile'] as const
export const OIDC_NAME_MAX_LENGTH = 50
const OIDC_DISCOVERY_PATH = '/.well-known/openid-configuration'

export function normalizeOidcIssuer(value: string): string | undefined {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return undefined
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) return undefined
  const path = url.pathname.endsWith(OIDC_DISCOVERY_PATH) ? url.pathname.slice(0, -OIDC_DISCOVERY_PATH.length) : url.pathname
  return `${url.origin}${path.replace(/\/+$/, '')}`
}

export function oidcDiscoveryUrl(issuer: string) {
  return `${issuer}${OIDC_DISCOVERY_PATH}`
}

// Discovery §4.3 requires the discovered issuer to be identical to the issuer it was fetched from; §4.1 drops a terminating
// slash before appending the well-known path, so that slash is the only difference accepted from the normalized issuer.
export function oidcIssuerMatches(issuer: string, discovered: unknown) {
  return discovered === issuer || discovered === `${issuer}/`
}

export function parseOidcScopes(value: string | undefined): string[] {
  const scopes = (value ?? '').split(/[\s,]+/).filter(Boolean)
  return [...new Set(['openid', ...(scopes.length > 0 ? scopes : OIDC_DEFAULT_SCOPES)])]
}

export function oidcDisplayName(value: string | undefined) {
  return value?.trim().slice(0, OIDC_NAME_MAX_LENGTH) || SOCIAL_AUTH_PROVIDER_NAMES.oidc
}

// Subjects are only unique per issuer, so OIDC account links are keyed by both.
export function oidcAccountId(issuer: string, subject: string) {
  return `${issuer}#${subject}`
}

// An OIDC link made under a previous issuer can no longer sign in, so it does not count as a linked method.
export function linkedAccountActive(account: { providerId: string; accountId: string }, oidcIssuer: string | undefined) {
  return account.providerId !== 'oidc' || (oidcIssuer !== undefined && account.accountId.startsWith(oidcAccountId(oidcIssuer, '')))
}

type AuthMessages = Messages['auth']
type AuthFailure = { status?: number; code?: string; message?: string } | null | undefined

/** Better Auth reports a stable code with English text; a known code gets the translated message, anything else keeps the server's wording. */
export function authErrorMessage(t: AuthMessages, failed: unknown, fallback: string): string {
  const code = failed && typeof failed === 'object' ? (failed as { code?: unknown }).code : undefined
  const known = typeof code === 'string' ? (t.errors as Record<string, string | undefined>)[code] : undefined
  return known ?? errorMessage(failed, fallback)
}

export function signInFailureMessage(t: AuthMessages, failed: AuthFailure): string {
  switch (classifySignInFailure(failed)) {
    case 'rate_limited':
      return t.signInFailure.rateLimited
    case 'invalid_credentials':
      return t.signInFailure.invalidCredentials
    default:
      return authErrorMessage(t, failed, t.signInFailure.fallback)
  }
}

export type AuthCapabilities = {
  password: boolean
  passwordReset: boolean
  socialProviders: SocialAuthProvider[]
  oidcName?: string
}

export type SignInCapabilities = AuthCapabilities & { selfSignup: boolean }

/**
 * The providers a page may offer to sign in with or link. The app's web view cannot finish a provider's sign-in itself, so
 * it offers them only when native social sign-in is available to that app, which hands the sign-in to the system browser:
 * the deployment allows it, can check that the app is the real STL Quest app, and the app runs the verified sign-in.
 */
export function offeredSocialProviders(
  providers: SocialAuthProvider[],
  { nativeApp, nativeSocialSignIn }: { nativeApp: boolean; nativeSocialSignIn: boolean },
) {
  return nativeApp && !nativeSocialSignIn ? [] : providers
}

export type SocialProviderConfig = {
  enabled: boolean
  clientId: string
  clientSecret: string
}

export type OidcProviderConfig = SocialProviderConfig & {
  allowSignup?: boolean
  issuer: string
  scopes: string[]
  name: string
}

/**
 * Sign in with Apple has no client secret to copy: STL Quest signs one with the team's key. `clientId` is the Services
 * ID and `clientSecret` holds the key's private key, so it is stored and masked like every other provider's secret.
 */
export type AppleProviderConfig = SocialProviderConfig & {
  teamId: string
  keyId: string
}

/** Apple's team and key identifiers: ten letters and digits, which Apple shows in upper case. */
export function normalizeAppleIdentifier(value: string): string | undefined {
  const normalized = value.trim().toUpperCase()
  return /^[A-Z0-9]{10}$/.test(normalized) ? normalized : undefined
}

export type SocialProviderConfigs = {
  apple?: AppleProviderConfig
  google?: SocialProviderConfig
  discord?: SocialProviderConfig
  oidc?: OidcProviderConfig
}

type ProviderCredentials = { clientId: string; clientSecret: string; issuer?: string; teamId?: string; keyId?: string }
/** Fields besides the client that decide whose accounts a provider signs in, or with which key. */
const PROVIDER_IDENTITY_FIELDS = ['issuer', 'teamId', 'keyId'] as const

/** An empty `clientSecret` keeps the stored one. */
export function socialProviderCredentialsChanged(current: IntegrationConfig[SocialAuthProvider], next: ProviderCredentials) {
  return (
    current?.clientId !== next.clientId ||
    (next.clientSecret !== '' && current?.clientSecret !== next.clientSecret) ||
    PROVIDER_IDENTITY_FIELDS.some(
      (field) =>
        next[field] !== undefined &&
        (current && field in current ? (current as Record<string, unknown>)[field] : undefined) !== next[field],
    )
  )
}

export function socialProviderNeedsRetest(
  current: IntegrationConfig[SocialAuthProvider],
  next: ProviderCredentials & { scopes?: string[] },
) {
  return (
    socialProviderCredentialsChanged(current, next) ||
    (next.scopes !== undefined &&
      JSON.stringify(current && 'scopes' in current ? current.scopes : undefined) !== JSON.stringify(next.scopes))
  )
}

export type SmtpEmailConfig = {
  from: string
  host: string
  port: number
  secure: boolean
  user?: string
  password?: string
  testedAt?: number
}

export const CLOUD_STORAGE_PROVIDERS = ['dropbox', 'google-drive', 'onedrive', 'box'] as const
export type CloudStorageProvider = (typeof CLOUD_STORAGE_PROVIDERS)[number]
export const CLOUD_STORAGE_PROVIDER_NAMES = {
  dropbox: 'Dropbox',
  'google-drive': 'Google Drive',
  onedrive: 'OneDrive',
  box: 'Box',
} as const satisfies Record<CloudStorageProvider, string>

export function isCloudStorageProvider(adapter: string): adapter is CloudStorageProvider {
  return (CLOUD_STORAGE_PROVIDERS as readonly string[]).includes(adapter)
}

export function isCloudStorageConfig(config: StorageConfig): config is Extract<StorageConfig, { adapter: CloudStorageProvider }> {
  return isCloudStorageProvider(config.adapter)
}

export function cloudStorageProviderName(provider: CloudStorageProvider) {
  return CLOUD_STORAGE_PROVIDER_NAMES[provider]
}

// The OAuth app identifies STL Quest to the provider and belongs to the deployment; the account that consents belongs to a workspace.
export type CloudStorageApp = {
  clientId: string
  clientSecret: string
  enabled?: boolean
}

// What an asset store needs: the deployment's app plus the workspace's authorised account.
export type CloudStorageCredentials = CloudStorageApp & { refreshToken?: string }

export type CloudStorageConnection = {
  refreshToken: string
  accountId?: string
  accountName?: string
  accountEmail?: string
  connectedAt?: number
}

export type PendingCloudAuthorization = {
  provider: CloudStorageProvider
  stateHash: string
  adminId: string
  redirectUri: string
  returnTo: string
  expiresAt: number
}

export type WorkspaceCloudStorage = {
  connections?: Partial<Record<CloudStorageProvider, CloudStorageConnection>>
  pending?: PendingCloudAuthorization
}

export type IntegrationConfig = SocialProviderConfigs & {
  passwordEnabled: boolean
  dropbox?: CloudStorageApp
  googleDrive?: CloudStorageApp
  oneDrive?: CloudStorageApp
  box?: CloudStorageApp
  smtp?: SmtpEmailConfig
}

export const CLOUD_STORAGE_APP_KEYS = {
  dropbox: 'dropbox',
  'google-drive': 'googleDrive',
  onedrive: 'oneDrive',
  box: 'box',
} as const satisfies Record<CloudStorageProvider, keyof IntegrationConfig>

export type AuthAdapterConfig = AuthCapabilities &
  SocialProviderConfigs & { oidcAllowSignup?: boolean; oidcAllowSignupSource?: 'database' | 'environment' }
export type PublicSocialProviderConfig = {
  configured: boolean
  enabled: boolean
  linked: boolean
  clientId: string
  secretConfigured: boolean
  source: 'database' | 'environment'
  allowSignup?: boolean
  allowSignupSource?: 'database' | 'environment'
  issuer?: string
  scopes?: string[]
  name?: string
  teamId?: string
  keyId?: string
}

export type PublicSmtpConfig = {
  configured: boolean
  from: string
  source?: 'database' | 'environment'
  testedAt?: number
  host: string
  port: number
  secure: boolean
  user?: string
  passwordConfigured: boolean
}

export type PublicIntegrationConfig = {
  origin: string
  passwordEnabled: boolean
  passwordForcedByRecovery: boolean
  passwordSource: 'database' | 'environment'
  providers: Record<SocialAuthProvider, PublicSocialProviderConfig>
  cloudStorage: Record<CloudStorageProvider, PublicCloudStorageApp>
  smtp: PublicSmtpConfig
}

export type PublicCloudStorageApp = {
  configured: boolean
  enabled: boolean
  clientId: string
  secretConfigured: boolean
  callbackUrl: string
}

export type PublicCloudConnection = {
  available: boolean
  connected: boolean
  accountName?: string
  accountEmail?: string
}
