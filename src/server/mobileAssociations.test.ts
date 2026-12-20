import { afterEach, describe, expect, it, vi } from 'vitest'
import { androidAssetLinksResponse, appleAppSiteAssociationResponse } from './mobileAssociations'

afterEach(() => vi.unstubAllEnvs())

const fingerprint = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0')).join(':')

function hosted(identity: { teamId?: string; fingerprints?: string } = { teamId: 'abcde12345', fingerprints: fingerprint }) {
  vi.stubEnv('STLQUEST_HOSTED', 'true')
  vi.stubEnv('STLQUEST_HOSTED_APPLE_TEAM_ID', identity.teamId ?? '')
  vi.stubEnv('STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS', identity.fingerprints ?? '')
}

type Component = { '/': string }

/** Whether iOS opens `path` in the app under these components: the first whose pattern matches, `*` matching any run of characters. */
function opensApp(components: Component[], path: string) {
  const matches = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(path)
  return components.some((component) => matches(component['/']))
}

async function appleComponents() {
  const body = (await appleAppSiteAssociationResponse().json()) as { applinks: { details: [{ components: Component[] }] } }
  return body.applinks.details[0].components
}

// The system browser finishes a sign-in the app starts only if these pages stay in it. The app takes the return through its
// authentication session's https callback, never as a universal link a tap elsewhere could open.
const signInPaths = [
  '/sign-in',
  '/native-auth/return',
  '/native-auth/return/',
  '/api/auth/callback/google',
  '/api/auth/oauth2/callback/oidc',
  '/api/storage/google-drive/callback',
]
// The plan page, which the app does not show, and where Stripe returns a buyer who paid in the browser.
const purchasePaths = ['/plan']
// Links people receive by email or share, which open the app.
const sharedPaths = [
  '/',
  '/invite/abc',
  '/reset-password',
  '/api/auth/reset-password/abc',
  '/api/auth/verify-email',
  '/archive',
  '/calculator',
  '/settings',
  '/settings/printers',
  '/admin/users',
  '/account',
  '/about',
]

describe('Apple app site association', () => {
  it('is served as JSON for the app under the configured team', async () => {
    hosted({ teamId: 'abcde12345' })
    const response = appleAppSiteAssociationResponse()
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/json')
    const body = (await response.json()) as { applinks: { details: [{ appIDs: string[] }] } }
    expect(body.applinks.details[0].appIDs).toEqual(['ABCDE12345.quest.stl'])
  })

  it("names the app for web credentials, so only its authentication session takes a sign-in's https return", async () => {
    hosted()
    const body = (await appleAppSiteAssociationResponse().json()) as { webcredentials: { apps: string[] } }
    expect(body.webcredentials).toEqual({ apps: ['ABCDE12345.quest.stl'] })
  })

  it('opens shared links in the app and leaves sign-in to the browser', async () => {
    hosted()
    const components = await appleComponents()
    expect(sharedPaths.filter((path) => !opensApp(components, path))).toEqual([])
    expect(signInPaths.filter((path) => opensApp(components, path))).toEqual([])
  })

  it('leaves the plan page to the browser, since the app sells no plans', async () => {
    hosted()
    const components = await appleComponents()
    expect(purchasePaths.filter((path) => opensApp(components, path))).toEqual([])
  })

  it('claims each page exactly, not every page that starts with its name', async () => {
    hosted()
    const components = await appleComponents()
    expect(['/planner', '/invite', '/settingsx', '/administrator'].filter((path) => opensApp(components, path))).toEqual([])
  })
})

describe('Android asset links', () => {
  it('is served as JSON for the app under each configured signing certificate', async () => {
    hosted({ fingerprints: ` ${fingerprint}, ${fingerprint.toLowerCase()} ` })
    const response = androidAssetLinksResponse()
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/json')
    expect(await response.json()).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'quest.stl',
          sha256_cert_fingerprints: [fingerprint.toUpperCase(), fingerprint.toUpperCase()],
        },
      },
    ])
  })
})

describe('mobile associations outside a configured hosted service', () => {
  it('do not exist on a self-hosted install, even with an app identity configured', () => {
    hosted()
    vi.stubEnv('STLQUEST_HOSTED', 'false')
    expect(appleAppSiteAssociationResponse().status).toBe(404)
    expect(androidAssetLinksResponse().status).toBe(404)
  })

  it('do not exist until the hosted service has an app identity', () => {
    hosted({})
    expect(appleAppSiteAssociationResponse().status).toBe(404)
    expect(androidAssetLinksResponse().status).toBe(404)
  })

  it('refuse a malformed app identity instead of publishing it', () => {
    hosted({ teamId: 'team', fingerprints: 'not-a-fingerprint' })
    expect(() => appleAppSiteAssociationResponse()).toThrow('STLQUEST_HOSTED_APPLE_TEAM_ID')
    expect(() => androidAssetLinksResponse()).toThrow('STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS')
  })
})
