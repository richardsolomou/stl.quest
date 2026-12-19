import type { ExpoConfig } from 'expo/config'
import { describe, expect, it } from 'vitest'
import { mobileAppId } from '../../src/contracts/appLinks.ts'
import resolveConfig from '../app.config.ts'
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
  it('takes its store version from the package, which a @stl.quest/mobile changeset bumps', () => {
    expect(appConfig.expo).not.toHaveProperty('version')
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

  it('claims links to the hosted service on iOS', () => {
    expect(resolved.ios?.associatedDomains).toEqual(['applinks:stl.quest'])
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
