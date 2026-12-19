import { describe, expect, it } from 'vitest'
import { SOCIAL_AUTH_PROVIDERS } from '../core/auth'
import { SOCIAL_PROVIDER_OPTIONS, SOCIAL_PROVIDER_SETTINGS } from './socialProviderSettings'

describe('social provider settings', () => {
  it('keeps every supported provider configurable', () => {
    expect(SOCIAL_PROVIDER_OPTIONS.map(({ id }) => id)).toEqual(SOCIAL_AUTH_PROVIDERS)
  })

  it('only asks for the values each provider’s console requires', () => {
    expect(Object.fromEntries(SOCIAL_AUTH_PROVIDERS.map((provider) => [provider, SOCIAL_PROVIDER_SETTINGS[provider].setupValues]))).toEqual(
      {
        apple: ['domain', 'notifications'],
        google: ['origin'],
        discord: [],
        oidc: [],
      },
    )
  })
})
