import { createPrivateKey, sign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { NATIVE_PLATFORMS, type NativePlatform } from '../src/contracts/nativeBridge.ts'

/** Files that change how CI builds, checks, uploads or records the app without shipping in it. A path ending in `/` covers its directory. */
export const DELIVERY_TOOLING = [
  '.github/actions/app-store-connect-key/',
  '.github/actions/record-mobile-delivery/',
  '.github/workflows/mobile-validation.yml',
  '.github/workflows/mobile.yml',
  'Gemfile',
  'Gemfile.lock',
  'fastlane/',
  'mobile/toolchain.json',
  'scripts/mobileArchive.test.ts',
  'scripts/mobileArchive.ts',
  'scripts/mobileDelivery.ts',
  'scripts/mobileDeliveryPlan.ts',
]

/** What the app ships: the shell, the shared source it imports, and the manifests and lockfiles. The planner digests these alone. */
export const SHIPPED_INPUTS = [
  'mobile/',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'src/contracts/',
  'src/core/socialAuthProviders.ts',
]
/** Directories inside a shipped input that the app never ships: the store listing graphics and the script that makes them. */
export const NOT_SHIPPED = ['mobile/store/']
export const isShipped = (file: string) => !NOT_SHIPPED.some((directory) => file.startsWith(directory))
/** Everything that can change what the app ships or how CI delivers it. PR validation starts for each, so `mobile-validation.yml` lists exactly these. */
export const MOBILE_INPUTS = [
  ...SHIPPED_INPUTS,
  ...DELIVERY_TOOLING.filter((file) => !SHIPPED_INPUTS.some((input) => input.endsWith('/') && file.startsWith(input))),
].sort()

/** The GitHub secrets each platform's delivery needs. The owner adds them; until then that platform's delivery skips. */
export const REQUIRED_SECRETS: Record<NativePlatform, string[]> = {
  ios: ['EXPO_TOKEN', 'APP_STORE_CONNECT_KEY_ID', 'APP_STORE_CONNECT_ISSUER_ID', 'APP_STORE_CONNECT_KEY_BASE64'],
  android: ['EXPO_TOKEN', 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'],
}

/** Which platform and channel deliveries can run, and what each skipped platform still lacks. */
export function deliveryMatrix({
  main,
  secrets,
  projectId,
}: {
  main: boolean
  secrets: Record<string, boolean>
  projectId: string | undefined
}) {
  const channels = main ? ['canary', 'stable'] : ['canary']
  const project = projectId ? [] : ['mobile/app.json extra.eas.projectId (run eas init in mobile/)']
  const missing = Object.fromEntries(
    NATIVE_PLATFORMS.map((platform) => [
      platform,
      [...project, ...REQUIRED_SECRETS[platform].filter((name) => !secrets[name]).map((name) => `secret ${name}`)],
    ]),
  ) as Record<NativePlatform, string[]>
  const include = NATIVE_PLATFORMS.filter((platform) => !missing[platform].length).flatMap((platform) =>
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
export function stepOutput(values: Record<string, string | boolean>) {
  const content = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, content)
  process.stdout.write(content)
}

const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as unknown

/**
 * The deliveries the checked-in app and the workflow's `HAS_*` flags allow. Only whether each secret exists reaches the
 * caller, never its value.
 */
export function deliveryReadiness(main: boolean, env: NodeJS.ProcessEnv = process.env) {
  const secrets = Object.fromEntries(
    Object.values(REQUIRED_SECRETS)
      .flat()
      .map((name) => [name, env[`HAS_${name}`] === 'true']),
  )
  const projectId = z
    .object({ expo: z.object({ extra: z.object({ eas: z.object({ projectId: z.string().min(1).optional() }).optional() }).optional() }) })
    .parse(readJson('mobile/app.json')).expo.extra?.eas?.projectId
  return deliveryMatrix({ main, secrets, projectId })
}

/** Names each platform that is not set up and what the owner must add, in the log and the run summary. */
export function reportSkippedPlatforms(missing: Record<NativePlatform, string[]>) {
  const skipped = NATIVE_PLATFORMS.filter((platform) => missing[platform].length).map(
    (platform) => `- ${platform} skips until the owner adds: ${missing[platform].join(', ')}`,
  )
  if (skipped.length && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${skipped.join('\n')}\n`)
  for (const line of skipped) console.error(line)
}

async function run(command: string | undefined) {
  if (command === 'matrix') {
    const { include, missing } = deliveryReadiness(process.env.GITHUB_REF === 'refs/heads/main')
    reportSkippedPlatforms(missing)
    // GitHub masks every line of a multi-line secret, so it drops a job output holding a brace once the Play service account's JSON exists.
    stepOutput({
      platforms: JSON.stringify([...new Set(include.map(({ platform }) => platform))]),
      channels: JSON.stringify([...new Set(include.map(({ channel }) => channel))]),
    })
  } else if (command === 'check-ios-version') {
    // Expo takes the store version from the package, which a @stl.quest/mobile changeset bumps.
    const { version } = z.object({ version: z.string().min(1) }).parse(readJson('mobile/package.json'))
    const env = (name: string) => z.string().min(1, `${name} is not set`).parse(process.env[name])
    const versions = await appStoreVersions({
      keyId: env('APP_STORE_CONNECT_KEY_ID'),
      issuerId: env('APP_STORE_CONNECT_ISSUER_ID'),
      privateKey: readFileSync(env('APP_STORE_CONNECT_KEY_PATH'), 'utf8'),
      // The plan step resolves the bundle ID from Expo's config, which takes it from the app's identity contract.
      bundleId: env('MOBILE_APPLICATION_ID'),
    })
    checkIosAppVersion(version, versions)
    console.log(`iOS ${version} is above every approved App Store version`)
  } else {
    throw new Error('Usage: mobileDelivery.ts matrix | check-ios-version')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(process.argv[2])
