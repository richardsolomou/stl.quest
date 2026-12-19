import { createPrivateKey, sign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

/**
 * Everything that can change what the app ships or how CI builds, checks and uploads it: the shell, the shared source it
 * imports, the manifests and lockfiles, and the delivery tooling. A path ending in `/` covers its directory. PR validation
 * starts for each one, so `mobile-validation.yml` lists exactly these.
 */
export const MOBILE_INPUTS = [
  '.github/actions/app-store-connect-key/',
  '.github/workflows/mobile-validation.yml',
  '.github/workflows/mobile.yml',
  'Gemfile',
  'Gemfile.lock',
  'fastlane/',
  'mobile/',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/mobileDelivery.ts',
  'src/contracts/',
]

export const PLATFORMS = ['ios', 'android'] as const
export type Platform = (typeof PLATFORMS)[number]

/** The GitHub secrets each platform's delivery needs. The owner adds them; until then that platform's delivery skips. */
export const REQUIRED_SECRETS: Record<Platform, string[]> = {
  ios: ['EXPO_TOKEN', 'APP_STORE_CONNECT_KEY_ID', 'APP_STORE_CONNECT_ISSUER_ID', 'APP_STORE_CONNECT_KEY_BASE64'],
  android: ['EXPO_TOKEN', 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'],
}

const appSchema = z.object({
  expo: z.object({
    version: z.string().min(1).optional(),
    ios: z.object({ bundleIdentifier: z.string().min(1) }).optional(),
    extra: z.object({ eas: z.object({ projectId: z.string().min(1).optional() }).optional() }).optional(),
  }),
})
type App = z.infer<typeof appSchema>

/** Which platform and channel deliveries can run, and what each skipped platform still lacks. */
export function deliveryMatrix({ main, secrets, app }: { main: boolean; secrets: Record<string, boolean>; app: App }) {
  const channels = main ? ['canary', 'stable'] : ['canary']
  const project = app.expo.extra?.eas?.projectId ? [] : ['mobile/app.json extra.eas.projectId (run eas init in mobile/)']
  const missing = Object.fromEntries(
    PLATFORMS.map((platform) => [
      platform,
      [...project, ...REQUIRED_SECRETS[platform].filter((name) => !secrets[name]).map((name) => `secret ${name}`)],
    ]),
  ) as Record<Platform, string[]>
  const include = PLATFORMS.filter((platform) => !missing[platform].length).flatMap((platform) =>
    channels.map((channel) => ({ platform, channel })),
  )
  return { include, missing }
}

/** The version states in which Apple still accepts builds; any other state, including one Apple adds later, closes the version. */
const OPEN_VERSION_STATES = new Set([
  'PREPARE_FOR_SUBMISSION',
  'READY_FOR_REVIEW',
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'WAITING_FOR_EXPORT_COMPLIANCE',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
])

type AppStoreVersion = { versionString: string; appVersionState: string }

function compareVersions(left: string, right: string) {
  const parts = (version: string) => version.split('.').map(Number)
  const [a, b] = [parts(left), parts(right)]
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference) return difference
  }
  return 0
}

/**
 * Apple refuses every build, TestFlight included, whose marketing version is at or below an approved one ("previously
 * approved version", "train version is closed"). Fail before spending a native build on it.
 */
export function checkIosAppVersion(appVersion: string, versions: AppStoreVersion[]) {
  const closed = versions
    .filter(({ appVersionState }) => !OPEN_VERSION_STATES.has(appVersionState))
    .sort((left, right) => compareVersions(right.versionString, left.versionString))[0]
  if (closed && compareVersions(appVersion, closed.versionString) <= 0)
    throw new Error(
      `iOS ${appVersion} cannot ship: App Store Connect already holds version ${closed.versionString} (${closed.appVersionState}), ` +
        `and Apple refuses builds at or below an approved version. Add a @stl.quest/mobile changeset that raises the version above ${closed.versionString}.`,
    )
}

/** A short-lived App Store Connect API token. */
function appStoreConnectToken(keyId: string, issuerId: string, privateKey: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode({ iss: issuerId, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`
  const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(privateKey), dsaEncoding: 'ieee-p1363' })
  return `${unsigned}.${signature.toString('base64url')}`
}

const versionsSchema = z.object({
  data: z.array(z.object({ attributes: z.object({ versionString: z.string(), appVersionState: z.string().nullish() }) })),
})

/** Every iOS App Store version of the app with the bundle identifier, with its review state. */
export async function appStoreVersions({
  baseUrl = 'https://api.appstoreconnect.apple.com',
  keyId,
  issuerId,
  privateKey,
  bundleId,
}: {
  baseUrl?: string
  keyId: string
  issuerId: string
  privateKey: string
  bundleId: string
}) {
  const token = appStoreConnectToken(keyId, issuerId, privateKey)
  const get = async (path: string, query: Record<string, string>) => {
    const response = await fetch(`${baseUrl}${path}?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`App Store Connect answered ${response.status} for ${path}`)
    return (await response.json()) as unknown
  }
  const apps = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await get('/v1/apps', { 'filter[bundleId]': bundleId }))
  const app = apps.data[0]
  if (!app) throw new Error(`App Store Connect has no app with bundle identifier ${bundleId}; create its app record first`)
  const versions = versionsSchema.parse(
    await get(`/v1/apps/${app.id}/appStoreVersions`, {
      'filter[platform]': 'IOS',
      'fields[appStoreVersions]': 'versionString,appVersionState',
      limit: '200',
    }),
  )
  // A version without a state is unknown, so it counts as closed.
  return versions.data.map(({ attributes }) => ({
    versionString: attributes.versionString,
    appVersionState: attributes.appVersionState ?? 'UNKNOWN',
  }))
}

/** Prints `key=value` lines and, inside a GitHub Actions step, records them as its outputs. */
function stepOutput(values: Record<string, string>) {
  const content = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, content)
  process.stdout.write(content)
}

function readApp() {
  return appSchema.parse(JSON.parse(readFileSync('mobile/app.json', 'utf8')))
}

async function run(command: string | undefined) {
  if (command === 'matrix') {
    const secrets = Object.fromEntries(
      Object.values(REQUIRED_SECRETS)
        .flat()
        .map((name) => [name, process.env[`HAS_${name}`] === 'true']),
    )
    const { include, missing } = deliveryMatrix({ main: process.env.GITHUB_REF === 'refs/heads/main', secrets, app: readApp() })
    const skipped = PLATFORMS.filter((platform) => missing[platform].length).map(
      (platform) => `- ${platform} skips until the owner adds: ${missing[platform].join(', ')}`,
    )
    if (skipped.length && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${skipped.join('\n')}\n`)
    for (const line of skipped) console.error(line)
    stepOutput({ matrix: JSON.stringify({ include }), any: String(include.length > 0) })
  } else if (command === 'check-ios-version') {
    const { expo } = readApp()
    if (!expo.version || !expo.ios) throw new Error('mobile/app.json must name the version and the iOS bundle identifier')
    const env = (name: string) => z.string().min(1, `${name} is not set`).parse(process.env[name])
    const versions = await appStoreVersions({
      keyId: env('APP_STORE_CONNECT_KEY_ID'),
      issuerId: env('APP_STORE_CONNECT_ISSUER_ID'),
      privateKey: readFileSync(env('APP_STORE_CONNECT_KEY_PATH'), 'utf8'),
      bundleId: expo.ios.bundleIdentifier,
    })
    checkIosAppVersion(expo.version, versions)
    console.log(`iOS ${expo.version} is above every approved App Store version`)
  } else {
    throw new Error('Usage: mobileDelivery.ts matrix | check-ios-version')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(process.argv[2])
