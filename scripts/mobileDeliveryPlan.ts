import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { verifyAndroidBundle, verifyIosArchive } from './mobileArchive.ts'
import { NATIVE_PLATFORMS } from '../src/contracts/nativeBridge.ts'
import { DELIVERY_TOOLING, deliveryReadiness, isShipped, reportSkippedPlatforms, SHIPPED_INPUTS, stepOutput } from './mobileDelivery.ts'

const runtimeSchema = z.object({ runtimeVersion: z.string().min(1), appVersion: z.string().min(1) })
const payloadSchema = runtimeSchema.extend({ inputFingerprint: z.string().min(1) })
const deploymentSchema = z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/), payload: payloadSchema })
type Payload = z.infer<typeof payloadSchema>
type Deployment = z.infer<typeof deploymentSchema>
const platformSchema = z.enum(NATIVE_PLATFORMS)
type Platform = z.infer<typeof platformSchema>
const channelSchema = z.enum(['canary', 'stable'])
const receiptKinds = ['binary', 'update'] as const
type ReceiptKind = (typeof receiptKinds)[number]
/** The latest delivery of each kind on one platform and channel. */
type Receipts = Record<ReceiptKind, Deployment | null>

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

function isAncestor(root: string, older: string, newer: string) {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', older, newer], { cwd: root, encoding: 'utf8' })
  if (result.status === 0) return true
  if (result.status === 1) return false
  throw new Error(`Cannot compare revisions ${older} and ${newer}: ${result.stderr}`, { cause: result.error })
}

/**
 * A digest of every input the app ships in the revision's tree; the delivery tooling and the store listing graphics ship nothing. The root manifest counts only for its package manager and
 * engines, so a web release's version bump leaves the app alone.
 */
export function mobileInputDigest(root: string, revision: string) {
  const hash = createHash('sha256')
  const entries = git(root, 'ls-tree', '-r', '-z', revision, '--', ...SHIPPED_INPUTS)
    .split('\0')
    .filter(Boolean)
  for (const entry of entries) {
    const [metadata, file] = entry.split('\t')
    if (!isShipped(file)) continue
    if (file === 'package.json') {
      const { packageManager, engines } = JSON.parse(git(root, 'show', `${revision}:package.json`)) as Record<string, unknown>
      hash.update(`${file}\0${JSON.stringify([packageManager, engines])}\0`)
    } else hash.update(`${file}\0${metadata.split(' ')[2]}\0`)
  }
  return hash.digest('hex')
}

/** The mobile inputs and the public Expo variables, which EAS bakes into the JavaScript bundle. */
export function mobileInputFingerprint(root: string, revision: string, env: NodeJS.ProcessEnv = process.env) {
  const publicEnvironment = Object.keys(env)
    .filter((key) => key.startsWith('EXPO_PUBLIC_') && env[key] !== undefined)
    .sort()
    .map((key) => [key, env[key]])
  return createHash('sha256').update(mobileInputDigest(root, revision)).update(JSON.stringify(publicEnvironment)).digest('hex')
}

function expoConfig(root: string) {
  const mobile = path.join(root, 'mobile')
  const require = createRequire(path.join(mobile, 'package.json'))
  const { getConfig } = require('expo/config') as { getConfig: (projectRoot: string) => { exp: unknown } }
  const fingerprintPolicy = z.object({ policy: z.literal('fingerprint') })
  return z
    .object({
      version: z.string().min(1),
      runtimeVersion: fingerprintPolicy,
      ios: z.object({ bundleIdentifier: z.string().min(1), version: z.string().optional() }),
      android: z.object({ package: z.string().min(1), version: z.string().optional() }),
    })
    .parse(getConfig(mobile).exp)
}

/** The bundle ID or package the platform's build carries, as Expo resolves it from the app's identity contract. */
function applicationId(config: ReturnType<typeof expoConfig>, platform: Platform) {
  return platform === 'ios' ? config.ios.bundleIdentifier : config.android.package
}

/** The installed app's native runtime, as Expo's fingerprint resolves it, and its store version. */
export function nativeRuntime(root: string, platform: Platform) {
  const mobile = path.join(root, 'mobile')
  const config = expoConfig(root)
  const cli = path.join(mobile, 'node_modules/expo-updates/bin/cli.js')
  const resolved = JSON.parse(
    execFileSync(process.execPath, [cli, 'runtimeversion:resolve', '--platform', platform, '--workflow', 'managed'], {
      cwd: mobile,
      encoding: 'utf8',
      maxBuffer: 8_000_000,
    }),
  ) as { runtimeVersion: unknown }
  return runtimeSchema.parse({ runtimeVersion: resolved.runtimeVersion, appVersion: config[platform].version ?? config.version })
}

/**
 * What one platform and channel still needs: a binary for a new runtime or app version, and an OTA update for new inputs.
 * A queued run for a revision older than a receipt delivers nothing, so it cannot roll the channel back.
 */
export function planMobileDelivery(root: string, revision: string, current: Payload, receipts: Receipts, forceBuild: boolean) {
  for (const previous of Object.values(receipts)) {
    if (!previous || previous.sha === revision) continue
    if (isAncestor(root, revision, previous.sha)) return { build: false, update: false }
    if (!isAncestor(root, previous.sha, revision))
      throw new Error(`Mobile revision ${revision} does not contain delivered revision ${previous.sha}`)
  }
  const { binary, update: published } = receipts
  const build = forceBuild || binary?.payload.runtimeVersion !== current.runtimeVersion || binary.payload.appVersion !== current.appVersion
  const update =
    build || published?.payload.runtimeVersion !== current.runtimeVersion || published.payload.inputFingerprint !== current.inputFingerprint
  return { build, update }
}

/**
 * Whether a release must dispatch delivery: some channel that is set up has no update receipt, or received its last one
 * from other mobile inputs. The run's own plan then skips what each channel already has.
 */
export function releaseChangesMobile(root: string, revision: string, deliveredRevisions: (string | null)[]) {
  const digest = mobileInputDigest(root, revision)
  return deliveredRevisions.some((previous) => !previous || mobileInputDigest(root, previous) !== digest)
}

function github(...args: string[]) {
  return execFileSync('gh', ['api', ...args], { encoding: 'utf8' }).trim()
}

const environment = (platform: Platform, channel: string, kind: ReceiptKind) => `mobile-${platform}-${channel}-${kind}`

function delivered(platform: Platform, channel: string, kind: ReceiptKind) {
  const records = z
    .array(z.unknown())
    .parse(
      JSON.parse(
        github(`repos/${process.env.GITHUB_REPOSITORY}/deployments?environment=${environment(platform, channel, kind)}&per_page=1`),
      ),
    )
  return records.length ? deploymentSchema.parse(records[0]) : null
}

/** Whether PR validation must build both apps although their runtimes match: the delivery tooling builds them differently. */
function toolingChanged(root: string, base: string) {
  return git(root, 'diff', '--name-only', base, 'HEAD', '--', ...DELIVERY_TOOLING).trim() !== ''
}

function run([command, ...args]: string[]) {
  const root = process.cwd()
  if (command === 'validation-builds' && args[0]) {
    const base = path.resolve(args[0])
    const runtime = (tree: string, platform: Platform) => {
      try {
        return JSON.stringify(nativeRuntime(tree, platform))
      } catch {
        // A base before the fingerprint runtime (or before the app) has no comparable runtime.
        return null
      }
    }
    const tooling = toolingChanged(root, git(base, 'rev-parse', 'HEAD').trim())
    stepOutput(
      Object.fromEntries(
        NATIVE_PLATFORMS.map((platform) => {
          const before = runtime(base, platform)
          return [platform, tooling || before === null || before !== runtime(root, platform)]
        }),
      ),
    )
    return
  }
  if (command === 'changed') {
    const { include, missing } = deliveryReadiness(true)
    reportSkippedPlatforms(missing)
    const revisions = include.map(({ platform, channel }) => delivered(platform, channel, 'update')?.sha ?? null)
    const changed = include.length > 0 && releaseChangesMobile(root, git(root, 'rev-parse', 'HEAD').trim(), revisions)
    if (include.length && !changed)
      console.error('Every channel that is set up already has these mobile inputs, so the release dispatches none.')
    stepOutput({ changed })
    return
  }
  if (command === 'verify') {
    const platform = platformSchema.parse(args[0])
    if (!args[1]) throw new Error('Expected a built archive')
    const config = expoConfig(root)
    const expected = {
      ...runtimeSchema.parse({ runtimeVersion: process.env.MOBILE_RUNTIME_VERSION, appVersion: process.env.MOBILE_APP_VERSION }),
      channel: channelSchema.parse(process.env.MOBILE_UPDATE_CHANNEL),
    }
    if (platform === 'ios') verifyIosArchive(args[1], { ...expected, applicationId: applicationId(config, platform) })
    else {
      const { androidTargetSdk } = z
        .object({ androidTargetSdk: z.number().int() })
        .parse(JSON.parse(readFileSync(path.join(root, 'mobile/toolchain.json'), 'utf8')))
      verifyAndroidBundle(args[1], { ...expected, applicationId: applicationId(config, platform), targetSdk: androidTargetSdk })
    }
    return
  }
  const platform = platformSchema.parse(args[0])
  const channel = channelSchema.parse(args[1])
  const revision = git(root, 'rev-parse', 'HEAD').trim()
  const main = process.env.GITHUB_REF === 'refs/heads/main'
  if (main && !isAncestor(root, revision, 'refs/remotes/origin/main'))
    throw new Error(`Mobile revision ${revision} is not in origin/main; dispatch from its branch for a canary build`)
  if (command === 'plan') {
    const payload = { ...nativeRuntime(root, platform), inputFingerprint: mobileInputFingerprint(root, revision) }
    // Branch canaries are for testing a binary: they always build, publish no update and leave no receipt.
    const plan = main
      ? planMobileDelivery(
          root,
          revision,
          payload,
          { binary: delivered(platform, channel, 'binary'), update: delivered(platform, channel, 'update') },
          process.env.FORCE_MOBILE_BUILD === 'true',
        )
      : { build: true, update: false }
    stepOutput({ ...payload, applicationId: applicationId(expoConfig(root), platform), ...plan })
  } else if (command === 'record') {
    const kind = z.enum(receiptKinds).parse(args[2])
    if (!main) throw new Error('Only main deliveries can be recorded')
    const payload = payloadSchema.parse({
      runtimeVersion: process.env.MOBILE_RUNTIME_VERSION,
      appVersion: process.env.MOBILE_APP_VERSION,
      inputFingerprint: process.env.MOBILE_INPUT_FINGERPRINT,
    })
    const record = z.object({ id: z.number() }).parse(
      JSON.parse(
        execFileSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/deployments`, '--method', 'POST', '--input', '-'], {
          encoding: 'utf8',
          input: JSON.stringify({
            ref: revision,
            environment: environment(platform, channel, kind),
            auto_merge: false,
            required_contexts: [],
            production_environment: channel === 'stable',
            payload,
          }),
        }),
      ),
    )
    github(
      `repos/${process.env.GITHUB_REPOSITORY}/deployments/${record.id}/statuses`,
      '--method',
      'POST',
      '-f',
      'state=success',
      '-f',
      `log_url=${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    )
  } else {
    throw new Error(
      'Usage: mobileDeliveryPlan.ts plan|record <ios|android> <canary|stable> [binary|update], verify <ios|android> <archive>, validation-builds <base-root>, or changed',
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run(process.argv.slice(2))
