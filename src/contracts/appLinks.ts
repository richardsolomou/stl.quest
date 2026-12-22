/**
 * The identity and verified links of the STL Quest app, shared by the app's Expo config and the hosted service's
 * association files. Only the hosted service is claimed: a self-hosted domain cannot prove it belongs to the app.
 */

/** The iOS bundle identifier and Android package. Permanent once the app is in the stores. */
export const mobileAppId = 'quest.stl'

/** The host whose links open the app. */
export const appLinkHost = 'stl.quest'

/** One claimed path: the exact path, or every path under a prefix that ends in `/`. */
export type AppLinkPath = { path: string } | { prefix: `${string}/` }

/**
 * Pages that open the app instead of the browser: the signed-in app and the links its emails send. Anything else stays in
 * the browser, above all sign-in, provider and storage callbacks, which finish only where the sign-in started, and the
 * plan page, which the app does not show and where Stripe returns a buyer. Explicit paths, not a catch-all with
 * exclusions, because Android 14 and earlier ignore a server's exclusions.
 */
export const appLinkPaths: readonly AppLinkPath[] = [
  { path: '/' },
  { path: '/archive' },
  { path: '/calculator' },
  { path: '/settings' },
  { prefix: '/settings/' },
  { prefix: '/admin/' },
  { path: '/account' },
  { path: '/about' },
  { prefix: '/invite/' },
  { path: '/reset-password' },
  { prefix: '/api/auth/reset-password/' },
  { path: '/api/auth/verify-email' },
]

/** The App Store page, without a country code so it opens in the visitor's own storefront. */
export const appStoreUrl = 'https://apps.apple.com/app/stl-quest/id6849779639'

/** The Google Play page, which shows the app only to someone who has joined its closed test. */
export const googlePlayUrl = `https://play.google.com/store/apps/details?id=${mobileAppId}`

/**
 * Google Play admits only the members of the closed test's testers' group, so the badge walks through joining it first.
 * Without a group to join, the site shows no Google Play badge at all.
 */
export const androidBeta: { group: string; optIn: string } | null = {
  group: 'https://groups.google.com/g/stl-quest-android-beta/about',
  optIn: 'https://play.google.com/apps/testing/quest.stl',
}
