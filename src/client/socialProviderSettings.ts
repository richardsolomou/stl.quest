import { SOCIAL_AUTH_PROVIDER_NAMES, SOCIAL_AUTH_PROVIDERS, type SocialAuthProvider } from '../core/auth'

/**
 * Values the provider's console asks for besides the callback URL: the STL Quest origin, its bare domain, or the URL Apple
 * sends account notices to.
 */
export type SocialProviderSetupValue = 'origin' | 'domain' | 'notifications'

/** Setup copy (description, console name, steps) lives in `t.settings.socialProviders`. */
export const SOCIAL_PROVIDER_SETTINGS = {
  apple: {
    name: SOCIAL_AUTH_PROVIDER_NAMES.apple,
    consoleUrl: 'https://developer.apple.com/account/resources/identifiers/list/serviceId',
    setupValues: ['domain', 'notifications'],
  },
  google: {
    name: SOCIAL_AUTH_PROVIDER_NAMES.google,
    consoleUrl: 'https://console.cloud.google.com/auth/clients',
    setupValues: ['origin'],
  },
  discord: {
    name: SOCIAL_AUTH_PROVIDER_NAMES.discord,
    consoleUrl: 'https://discord.com/developers/applications',
    setupValues: [],
  },
  oidc: {
    name: 'OpenID Connect',
    setupValues: [],
  },
} as const satisfies Record<SocialAuthProvider, { name: string; consoleUrl?: string; setupValues: readonly SocialProviderSetupValue[] }>

export const SOCIAL_PROVIDER_OPTIONS = SOCIAL_AUTH_PROVIDERS.map((id) => ({ id, ...SOCIAL_PROVIDER_SETTINGS[id] }))
