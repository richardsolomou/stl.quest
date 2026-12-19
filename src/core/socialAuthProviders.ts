/** The sign-in providers STL Quest offers, in a module with no imports so the native shell can bundle it. */
export const SOCIAL_AUTH_PROVIDERS = ['google', 'discord', 'oidc'] as const
export type SocialAuthProvider = (typeof SOCIAL_AUTH_PROVIDERS)[number]
