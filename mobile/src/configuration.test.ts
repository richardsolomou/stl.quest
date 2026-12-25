import type { ExpoConfig } from 'expo/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileAppId } from '../../src/contracts/appLinks.ts'
import resolveConfig, { withDownloadsOnOldAndroid } from '../app.config.ts'
import appConfig from '../app.json'
import packageMetadata from '../package.json'

const resolved = resolveConfig({
  config: appConfig.expo as ExpoConfig,
  projectRoot: '',
  staticConfigPath: null,
  packageJsonPath: null,
})

type IntentData = { scheme?: string; host?: string; path?: string; pathPrefix?: string }

/** Whether Android opens `url` in the app under this filter's data: an exact `path` or a `pathPrefix` match. */
function androidOpensApp(data: IntentData[], url: string) {
  const { protocol, host, pathname } = new URL(url)
  return data.some(
    (entry) =>
      `${entry.scheme}:` === protocol &&
      entry.host === host &&
      (entry.path === pathname || (entry.pathPrefix !== undefined && pathname.startsWith(entry.pathPrefix))),
  )
}

const appLinkFilters = () => resolved.android?.intentFilters?.filter((filter) => filter.autoVerify) ?? []
const appLinkData = () => appLinkFilters().flatMap((filter) => (filter.data ?? []) as IntentData[])

describe('mobile application configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("points a delivery build's updates at the Expo project and the channel it listens on", () => {
    vi.stubEnv('MOBILE_UPDATE_CHANNEL', 'canary')
    const withProject = resolveConfig({
      config: { ...appConfig.expo, extra: { eas: { projectId: 'project-1' } } } as ExpoConfig,
      projectRoot: '',
      staticConfigPath: null,
      packageJsonPath: null,
    })
    expect(withProject.updates).toEqual({ url: 'https://u.expo.dev/project-1', requestHeaders: { 'expo-channel-name': 'canary' } })
  })

  it('names no update service or channel outside a delivery build without an Expo project', () => {
    const withoutProject = resolveConfig({
      config: { ...appConfig.expo, extra: undefined } as ExpoConfig,
      projectRoot: '',
      staticConfigPath: null,
      packageJsonPath: null,
    })
    expect(withoutProject.updates).toEqual({})
  })

  it('takes its store version from the package, which a @stl.quest/mobile changeset bumps', () => {
    expect(appConfig.expo).not.toHaveProperty('version')
  })

  it('asks for storage only on Android 9 and older, which cannot save a download without it', async () => {
    const { mods } = withDownloadsOnOldAndroid({ name: 'STL Quest', slug: 'stl-quest' }) as ExpoConfig & {
      mods: { android: { manifest: (mod: unknown) => Promise<{ modResults: { manifest: Record<string, unknown> } }> } }
    }
    // A library's own request covers later versions too, which must not survive beside the app's.
    const library = { $: { 'android:name': 'android.permission.WRITE_EXTERNAL_STORAGE', 'android:maxSdkVersion': '32' } }
    const manifest = { $: {}, 'uses-permission': [library] }
    const written = await mods.android.manifest({ modRequest: {}, modResults: { manifest } })

    expect(written.modResults.manifest['uses-permission']).toEqual([
      { $: { 'android:name': 'android.permission.WRITE_EXTERNAL_STORAGE', 'android:maxSdkVersion': '28', 'tools:node': 'replace' } },
    ])
    expect(appConfig.expo.android.blockedPermissions).not.toContain('android.permission.WRITE_EXTERNAL_STORAGE')
  })

  it("explains the camera, which iOS's file picker offers for an upload and closes the app over without a reason", () => {
    expect(appConfig.expo.ios.infoPlist).toHaveProperty('NSCameraUsageDescription', expect.stringMatching(/\S/))
  })

  it('names the app by the identity the hosted service publishes, from one source', () => {
    expect([resolved.ios?.bundleIdentifier, resolved.android?.package]).toEqual([mobileAppId, mobileAppId])
    expect(appConfig.expo.ios).not.toHaveProperty('bundleIdentifier')
    expect(appConfig.expo.android).not.toHaveProperty('package')
  })

  it('builds in the notifications plugin it depends on, which adds the push entitlement and Android channel support', () => {
    expect(appConfig.expo.plugins).toContain('expo-notifications')
    expect(packageMetadata.dependencies).toHaveProperty('expo-notifications')
  })

  it("claims links to the hosted service on iOS, and the provider sign-in's https return its authentication session takes", () => {
    expect(resolved.ios?.associatedDomains).toEqual(['applinks:stl.quest', 'webcredentials:stl.quest'])
  })

  it('declares App Attest, which proves a provider sign-in starts in this app, against the service store builds use', () => {
    expect(resolved.ios?.entitlements).toEqual({ 'com.apple.developer.devicecheck.appattest-environment': 'production' })
  })

  it('asks Android to verify one browsable link filter', () => {
    expect(appLinkFilters()).toMatchObject([{ action: 'VIEW', autoVerify: true, category: ['BROWSABLE', 'DEFAULT'] }])
  })

  it('opens shared links in the app on Android and leaves sign-in to the browser', () => {
    const data = appLinkData()
    const shared = ['/', '/invite/abc', '/reset-password', '/api/auth/reset-password/abc', '/api/auth/verify-email', '/settings/printers']
    const signIn = [
      '/sign-in',
      '/native-auth',
      '/native-auth/return',
      '/api/auth/callback/google',
      '/api/auth/native-auth-token/exchange',
      '/api/storage/box/callback',
    ]
    expect(shared.filter((path) => !androidOpensApp(data, `https://stl.quest${path}`))).toEqual([])
    expect(signIn.filter((path) => androidOpensApp(data, `https://stl.quest${path}`))).toEqual([])
  })

  it('leaves the plan page to the browser on Android, since the app sells no plans', () => {
    expect(androidOpensApp(appLinkData(), 'https://stl.quest/plan')).toBe(false)
  })

  it('claims each Android path explicitly, never the whole host', () => {
    const data = appLinkData()
    expect(data.filter((entry) => entry.path === undefined && entry.pathPrefix === undefined)).toEqual([])
    expect(['/home', '/terms', '/anything'].filter((path) => androidOpensApp(data, `https://stl.quest${path}`))).toEqual([])
  })
})
