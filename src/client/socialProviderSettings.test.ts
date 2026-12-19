import { describe, expect, it } from 'vitest'
import { SOCIAL_AUTH_PROVIDERS } from '../core/auth'
import { SOCIAL_PROVIDER_OPTIONS } from './socialProviderSettings'

describe('social provider settings', () => {
  it('keeps every supported provider configurable', () => {
    expect(SOCIAL_PROVIDER_OPTIONS.map(({ id }) => id)).toEqual(SOCIAL_AUTH_PROVIDERS)
  })
})
