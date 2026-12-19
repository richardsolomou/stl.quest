import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SocialAuthProvider } from '../../../core/auth'
import { SocialProviderSetupInstructions } from './SocialProviderSetupInstructions'

const origin = 'https://print.example.com'

function instructions(provider: SocialAuthProvider) {
  return renderToStaticMarkup(
    <SocialProviderSetupInstructions provider={provider} origin={origin} callbackUrl={`${origin}/api/auth/callback/${provider}`} />,
  )
}

describe('SocialProviderSetupInstructions', () => {
  it('gives Apple the domain and the notification address it asks for, and no origin', () => {
    const html = instructions('apple')

    expect(html).toContain('<code class="min-w-0 flex-1 break-all text-xs">print.example.com</code>')
    expect(html).toContain('https://print.example.com/api/auth/callback/apple')
    expect(html).toContain('https://print.example.com/api/apple-notifications')
    expect(html).not.toContain(`>${origin}</code>`)
  })

  it('gives Google the origin and the callback', () => {
    const html = instructions('google')

    expect(html).toContain(`>${origin}</code>`)
    expect(html).toContain('https://print.example.com/api/auth/callback/google')
    expect(html).not.toContain('apple-notifications')
  })

  it.each(['discord', 'oidc'] as const)('gives %s only the callback', (provider) => {
    const html = instructions(provider)

    expect(html.match(/<code /g)).toHaveLength(1)
    expect(html).toContain(`https://print.example.com/api/auth/callback/${provider}`)
  })
})
