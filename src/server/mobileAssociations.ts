import { appLinkPaths, mobileAppId } from '../contracts/appLinks'
import { hostedDeployment } from './hosted'

const APPLE_TEAM_ID = 'STLQUEST_HOSTED_APPLE_TEAM_ID'
const ANDROID_CERT_FINGERPRINTS = 'STLQUEST_HOSTED_ANDROID_CERT_FINGERPRINTS'

/** The iOS app's App ID under the release team, or null before the team is set; a malformed team is refused by name. */
export function iosAppId() {
  const teamId = configured(APPLE_TEAM_ID)?.toUpperCase()
  if (!teamId) return null
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error(`${APPLE_TEAM_ID} must be a 10-character Apple team identifier`)
  return `${teamId}.${mobileAppId}`
}

/** The Play app-signing certificates' SHA-256 fingerprints, or null before they are set; a malformed one is refused by name. */
export function androidCertificateFingerprints() {
  const fingerprints = configured(ANDROID_CERT_FINGERPRINTS)
    ?.split(',')
    .map((fingerprint) => fingerprint.trim().toUpperCase())
    .filter(Boolean)
  if (!fingerprints?.length) return null
  if (fingerprints.some((fingerprint) => !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fingerprint))) {
    throw new Error(`${ANDROID_CERT_FINGERPRINTS} must list comma-separated SHA-256 certificate fingerprints`)
  }
  return fingerprints
}

/**
 * The Apple association: the app under the release team, opened for each claimed path, and named for web credentials, which
 * lets its authentication session take a sign-in's https return on this host (see `NATIVE_AUTH_RETURN_PATH`).
 */
export function appleAppSiteAssociationResponse() {
  return associationResponse(() => {
    const appId = iosAppId()
    if (!appId) return null
    const components = appLinkPaths.map((link) => ({ '/': 'path' in link ? link.path : `${link.prefix}*` }))
    return { applinks: { details: [{ appIDs: [appId], components }] }, webcredentials: { apps: [appId] } }
  })
}

/** The Android asset links: the app under each Play app-signing certificate. Its manifest claims the paths. */
export function androidAssetLinksResponse() {
  return associationResponse(() => {
    const fingerprints = androidCertificateFingerprints()
    if (!fingerprints) return null
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: mobileAppId, sha256_cert_fingerprints: fingerprints },
      },
    ]
  })
}

const configured = (name: string) => process.env[name]?.trim() || undefined

/** Only the hosted service publishes an association, and only once it has the app's release identity. */
function associationResponse(association: () => unknown) {
  const body = hostedDeployment() ? association() : null
  if (!body) return new Response('Not found', { status: 404 })
  return Response.json(body, { headers: { 'Cache-Control': 'public, max-age=3600' } })
}
