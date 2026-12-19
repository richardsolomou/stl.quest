import type { ConfigContext, ExpoConfig } from 'expo/config'
import { appLinkHost, appLinkPaths, mobileAppId } from '../src/contracts/appLinks.ts'

/**
 * `app.json` with the app's identity and verified links, from the contract the hosted service's association files read,
 * so the app claims exactly the paths the server vouches for.
 */
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  ios: { ...config.ios, bundleIdentifier: mobileAppId, associatedDomains: [`applinks:${appLinkHost}`] },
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
