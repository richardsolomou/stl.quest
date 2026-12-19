/**
 * The sign-in providers STL Quest offers, in a module with no imports so the native shell can bundle it. Apple comes
 * first: Apple asks for its sign-in to be offered at least as prominently as any other provider's.
 */
export const SOCIAL_AUTH_PROVIDERS = ['apple', 'google', 'discord', 'oidc'] as const
export type SocialAuthProvider = (typeof SOCIAL_AUTH_PROVIDERS)[number]
