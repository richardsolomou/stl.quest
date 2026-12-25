import type { ConfigContext, ExpoConfig } from 'expo/config'
import { AndroidConfig, withAndroidManifest, type ConfigPlugin } from 'expo/config-plugins'
import { appLinkHost, appLinkPaths, mobileAppId } from '../src/contracts/appLinks.ts'

function updates(config: ConfigContext['config']): ExpoConfig['updates'] {
  const projectId = (config.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId
  const channel = process.env.MOBILE_UPDATE_CHANNEL
  return {
    ...config.updates,
    ...(projectId ? { url: `https://u.expo.dev/${projectId}` } : {}),
    ...(channel ? { requestHeaders: { 'expo-channel-name': channel } } : {}),
  }
}

const WRITE_STORAGE = 'android.permission.WRITE_EXTERNAL_STORAGE'

/**
 * Lets Android 9 and older write to the Downloads folder, where the web view has the system save a file. Later versions
 * need no permission for that, so they are never asked: `replace` keeps a library from widening the range of versions.
 */
export const withDownloadsOnOldAndroid: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    const document = AndroidConfig.Manifest.ensureToolsAvailable(mod.modResults)
    const others = (document.manifest['uses-permission'] ?? []).filter(({ $ }) => $['android:name'] !== WRITE_STORAGE)
    const permission = { 'android:name': WRITE_STORAGE, 'android:maxSdkVersion': '28', 'tools:node': 'replace' }
    document.manifest['uses-permission'] = [...others, { $: permission }]
    return { ...mod, modResults: document }
  })

/**
 * `app.json` with the app's identity and verified links, from the contract the hosted service's association files read,
 * so the app claims exactly the paths the server vouches for. `webcredentials` lets an iOS authentication session take a
 * provider sign-in's https return on that host, and the App Attest entitlement lets it prove its sign-in starts against
 * Apple's production service, which store and TestFlight builds use whatever it says. It also points updates at the Expo
 * project in `app.json` and names the channel a delivery build listens on.
 */
const identified = ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  updates: updates(config),
  ios: {
    ...config.ios,
    bundleIdentifier: mobileAppId,
    associatedDomains: [`applinks:${appLinkHost}`, `webcredentials:${appLinkHost}`],
    entitlements: { ...config.ios?.entitlements, 'com.apple.developer.devicecheck.appattest-environment': 'production' },
  },
  android: {
    ...config.android,
    package: mobileAppId,
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        category: ['BROWSABLE', 'DEFAULT'],
        data: appLinkPaths.map((link) => ({
          scheme: 'https',
          host: appLinkHost,
          ...('path' in link ? { path: link.path } : { pathPrefix: link.prefix }),
        })),
      },
    ],
  },
})

export default (context: ConfigContext): ExpoConfig => withDownloadsOnOldAndroid(identified(context))
