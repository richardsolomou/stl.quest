import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { mobileAppId } from '../src/contracts/appLinks'
import { mobileInputDigest, mobileInputFingerprint, planMobileDelivery, releaseChangesMobile } from './mobileDeliveryPlan'

const repository = path.resolve(import.meta.dirname, '..')
let root: string
let base: string

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

function commit(files: Record<string, string> = { change: String(Math.random()) }) {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), content)
  }
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture')
  return git('rev-parse', 'HEAD')
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'stlquest-mobile-plan-'))
  git('init', '--quiet')
  base = commit({
    'package.json': JSON.stringify({ name: 'stl.quest', version: '2.0.0', packageManager: 'pnpm@12.13.0' }),
    'mobile/App.tsx': 'export default 1',
    'src/contracts/nativeBridge.ts': 'export const a = 1',
    'src/routes/index.tsx': 'export const page = 1',
  })
  git('update-ref', 'refs/remotes/origin/main', base)
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('mobileInputDigest', () => {
  it.each([
    ['the shell', { 'mobile/App.tsx': 'export default 2' }],
    ['the shared contract', { 'src/contracts/nativeBridge.ts': 'export const a = 2' }],
    ['the lockfile', { 'pnpm-lock.yaml': 'lockfileVersion: 9.0' }],
    ['the package manager', { 'package.json': JSON.stringify({ name: 'stl.quest', version: '2.0.0', packageManager: 'pnpm@13.0.0' }) }],
  ])('changes with %s', (_, files) => {
    expect(mobileInputDigest(root, commit(files))).not.toBe(mobileInputDigest(root, base))
  })

  it.each([
    ['a web page', { 'src/routes/index.tsx': 'export const page = 2' }],
    ['a web release version', { 'package.json': JSON.stringify({ name: 'stl.quest', version: '2.1.0', packageManager: 'pnpm@12.13.0' }) }],
    ['the delivery tooling, which ships nothing to the app', { 'fastlane/Fastfile': 'lane' }],
    ['the store listing graphics, which ship nothing to the app', { 'mobile/store/play/icon-512.png': 'png' }],
  ])('ignores %s', (_, files) => {
    expect(mobileInputDigest(root, commit(files))).toBe(mobileInputDigest(root, base))
  })
})

describe('the native runtime', () => {
  it('covers the build profiles and the bridge contract, so an OTA update cannot advertise a capability the binary lacks', async () => {
    const mobile = path.join(repository, 'mobile')
    const expoUpdates = realpathSync(path.join(mobile, 'node_modules/expo-updates/package.json'))
    const { createFingerprintAsync } = createRequire(expoUpdates)('@expo/fingerprint') as {
      createFingerprintAsync: (root: string, options: object) => Promise<{ sources: { filePath?: string; reasons: string[] }[] }>
    }
    const { sources } = await createFingerprintAsync(mobile, { platforms: ['ios', 'android'] })
    const byFile = Object.fromEntries(sources.filter(({ filePath }) => filePath).map(({ filePath, reasons }) => [filePath, reasons]))
    expect(byFile).toMatchObject({ 'eas.json': ['nativeBuildProfiles'], '../src/contracts/nativeBridge.ts': ['nativeCapabilities'] })
  }, 60_000)
})

describe("the app's resolved Expo config", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('carries the channel a delivery build listens on and the identity the plan hands to its uploads', () => {
    vi.stubEnv('MOBILE_UPDATE_CHANNEL', 'canary')
    const mobile = path.join(repository, 'mobile')
    const { getConfig } = createRequire(path.join(mobile, 'package.json'))('expo/config') as {
      getConfig: (projectRoot: string) => { exp: { updates?: { requestHeaders?: unknown }; ios?: { bundleIdentifier?: string } } }
    }
    const { exp } = getConfig(mobile)
    expect(exp.updates?.requestHeaders).toEqual({ 'expo-channel-name': 'canary' })
    expect(exp.ios?.bundleIdentifier).toBe(mobileAppId)
  })
})

describe('mobileInputFingerprint', () => {
  it('changes with a public Expo variable, which ships in the JavaScript bundle', () => {
    expect(mobileInputFingerprint(root, base, { EXPO_PUBLIC_APP_URL: 'https://a.example/' })).not.toBe(
      mobileInputFingerprint(root, base, { EXPO_PUBLIC_APP_URL: 'https://b.example/' }),
    )
  })

  it('ignores private variables', () => {
    expect(mobileInputFingerprint(root, base, { EXPO_TOKEN: 'a' })).toBe(mobileInputFingerprint(root, base, { EXPO_TOKEN: 'b' }))
  })
})

describe('planMobileDelivery', () => {
  const payload = { runtimeVersion: 'runtime-a', appVersion: '1.0.0', inputFingerprint: 'inputs-a' }
  const none = { binary: null, update: null }

  it('builds and publishes when nothing has been delivered', () => {
    expect(planMobileDelivery(root, base, payload, none, false)).toEqual({ build: true, update: true })
  })

  it('publishes an OTA update when JavaScript changed within the installed runtime', () => {
    const receipt = { sha: base, payload }
    expect(
      planMobileDelivery(root, commit(), { ...payload, inputFingerprint: 'inputs-b' }, { binary: receipt, update: receipt }, false),
    ).toEqual({
      build: false,
      update: true,
    })
  })

  it('builds when the native runtime changes', () => {
    expect(
      planMobileDelivery(root, base, { ...payload, runtimeVersion: 'runtime-b' }, { binary: { sha: base, payload }, update: null }, false)
        .build,
    ).toBe(true)
  })

  it('builds when the app version changes despite an unchanged native runtime', () => {
    expect(
      planMobileDelivery(root, base, { ...payload, appVersion: '1.1.0' }, { binary: { sha: base, payload }, update: null }, false).build,
    ).toBe(true)
  })

  it('skips an already delivered revision', () => {
    const receipt = { sha: base, payload }
    expect(planMobileDelivery(root, base, payload, { binary: receipt, update: receipt }, false)).toEqual({ build: false, update: false })
  })

  it('skips a later web-only revision with the same mobile inputs', () => {
    const receipt = { sha: base, payload }
    expect(planMobileDelivery(root, commit(), payload, { binary: receipt, update: receipt }, false)).toEqual({
      build: false,
      update: false,
    })
  })

  it('retries only the OTA update after a run that uploaded its binary and then failed', () => {
    const revision = commit()
    const current = { ...payload, inputFingerprint: 'inputs-b' }
    expect(
      planMobileDelivery(root, revision, current, { binary: { sha: revision, payload: current }, update: { sha: base, payload } }, false),
    ).toEqual({
      build: false,
      update: true,
    })
  })

  it('rebuilds an already delivered revision when asked to', () => {
    const receipt = { sha: base, payload }
    expect(planMobileDelivery(root, base, payload, { binary: receipt, update: receipt }, true).build).toBe(true)
  })

  it.each(['binary', 'update'] as const)('does not roll a newer %s back from an older queued delivery', (kind) => {
    const newer = { sha: commit(), payload }
    expect(planMobileDelivery(root, base, payload, { ...none, [kind]: newer }, false)).toEqual({ build: false, update: false })
  })

  it('rejects history that does not contain the delivered revision', () => {
    const delivered = commit()
    git('checkout', '--quiet', '--detach', base)
    const revision = commit()
    expect(() => planMobileDelivery(root, revision, payload, { binary: { sha: delivered, payload }, update: null }, false)).toThrow(
      'does not contain',
    )
  })
})

describe('releaseChangesMobile', () => {
  it('dispatches for a channel that has never received an update', () => {
    expect(releaseChangesMobile(root, base, [base, null])).toBe(true)
  })

  it('dispatches when a channel last received other mobile inputs', () => {
    const revision = commit({ 'mobile/App.tsx': 'export default 2' })
    expect(releaseChangesMobile(root, revision, [revision, base])).toBe(true)
  })

  it('skips a web-only release that every channel already has', () => {
    const revision = commit({ 'src/routes/index.tsx': 'export const page = 2' })
    expect(releaseChangesMobile(root, revision, [base, base])).toBe(false)
  })
})

describe('the release check', () => {
  const projectId = '00000000-0000-4000-8000-000000000000'
  const allSecrets = {
    HAS_EXPO_TOKEN: 'true',
    HAS_APP_STORE_CONNECT_KEY_ID: 'true',
    HAS_APP_STORE_CONNECT_ISSUER_ID: 'true',
    HAS_APP_STORE_CONNECT_KEY_BASE64: 'true',
    HAS_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'true',
  }

  /** Runs the planner's changed command against a fake `gh` that answers each environment's latest deployment. */
  function changed(env: Record<string, string>, receipts: Record<string, string>) {
    const bin = path.join(root, 'test-bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs')
const environment = /environment=([^&]+)/.exec(process.argv[3])[1]
const sha = JSON.parse(process.env.TEST_RECEIPTS)[environment]
const payload = { runtimeVersion: 'runtime-a', appVersion: '1.0.0', inputFingerprint: 'inputs-a' }
process.stdout.write(JSON.stringify(sha ? [{ sha, payload }] : []))
`,
      { mode: 0o755 },
    )
    const output = path.join(root, 'output')
    writeFileSync(output, '')
    const result = spawnSync(
      process.execPath,
      [path.join(repository, 'node_modules/tsx/dist/cli.mjs'), path.join(repository, 'scripts/mobileDeliveryPlan.ts'), 'changed'],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: 'test/app',
          TEST_RECEIPTS: JSON.stringify(receipts),
          ...env,
        },
      },
    )
    return {
      status: result.status,
      error: result.stderr,
      output: readFileSync(output, 'utf8'),
    }
  }

  const app = (expo: Record<string, unknown>) => ({ 'mobile/app.json': JSON.stringify({ expo }) })

  it('dispatches nothing until a platform is set up, and names what each one lacks', () => {
    commit(app({}))
    const result = changed(allSecrets, {})
    expect(result).toMatchObject({ status: 0, output: 'changed=false\n' })
    expect(result.error).toContain('- ios skips until the owner adds: mobile/app.json extra.eas.projectId')
    expect(result.error).toContain('- android skips until the owner adds: mobile/app.json extra.eas.projectId')
  })

  it('ignores the channels that are not set up, names them, and says why a current release dispatches nothing', () => {
    const revision = commit(app({ extra: { eas: { projectId } } }))
    const receipts = { 'mobile-android-canary-update': revision, 'mobile-android-stable-update': revision }
    const result = changed({ HAS_EXPO_TOKEN: 'true', HAS_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'true' }, receipts)
    expect(result).toMatchObject({ status: 0, output: 'changed=false\n' })
    expect(result.error).toContain('- ios skips until the owner adds: secret APP_STORE_CONNECT_KEY_ID')
    expect(result.error).toContain('Every channel that is set up already has these mobile inputs')
  })

  it('dispatches when a ready channel lacks the release mobile inputs', () => {
    const delivered = commit(app({ extra: { eas: { projectId } } }))
    commit({ 'mobile/App.tsx': 'export default 2' })
    const receipts = { 'mobile-android-canary-update': delivered, 'mobile-android-stable-update': delivered }
    expect(changed({ HAS_EXPO_TOKEN: 'true', HAS_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'true' }, receipts)).toMatchObject({
      status: 0,
      output: 'changed=true\n',
    })
  })
})

describe('delivery receipts', () => {
  const payload = { runtimeVersion: 'runtime-a', appVersion: '1.0.0', inputFingerprint: 'inputs-a' }

  /** Runs the planner's record command against a fake `gh` that logs each API call. */
  function record(platform: string, channel: string, kind: string, ref = 'refs/heads/main') {
    const bin = path.join(root, 'test-bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const input = args.includes('--input') ? JSON.parse(fs.readFileSync(0, 'utf8')) : null
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ args, input }) + '\\n')
process.stdout.write(JSON.stringify(input ? { id: 42 } : {}))
`,
      { mode: 0o755 },
    )
    const calls = path.join(root, 'api-calls')
    const result = spawnSync(
      process.execPath,
      [
        path.join(repository, 'node_modules/tsx/dist/cli.mjs'),
        path.join(repository, 'scripts/mobileDeliveryPlan.ts'),
        'record',
        platform,
        channel,
        kind,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REF: ref,
          GITHUB_REPOSITORY: 'test/app',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_RUN_ID: '123',
          MOBILE_RUNTIME_VERSION: payload.runtimeVersion,
          MOBILE_APP_VERSION: payload.appVersion,
          MOBILE_INPUT_FINGERPRINT: payload.inputFingerprint,
          TEST_CALLS: calls,
        },
      },
    )
    const logged = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
    return {
      status: result.status,
      error: result.stderr,
      calls: logged.map((line) => JSON.parse(line) as { args: string[]; input: unknown }),
    }
  }

  it.each([
    ['ios', 'canary', 'binary'],
    ['ios', 'stable', 'update'],
    ['android', 'stable', 'binary'],
  ])('records a %s %s %s as its own successful deployment', (platform, channel, kind) => {
    const { status, calls } = record(platform, channel, kind)
    expect(status).toBe(0)
    expect(calls[0]?.input).toEqual({
      ref: base,
      environment: `mobile-${platform}-${channel}-${kind}`,
      auto_merge: false,
      required_contexts: [],
      production_environment: channel === 'stable',
      payload,
    })
    expect(calls[1]?.args).toContain('state=success')
  })

  it('records nothing from a branch', () => {
    expect(record('ios', 'canary', 'binary', 'refs/heads/feature')).toMatchObject({ status: 1, calls: [] })
  })

  it('records nothing for a revision outside main history', () => {
    commit()
    expect(record('ios', 'stable', 'binary')).toMatchObject({ status: 1, calls: [] })
  })
})

describe('the release workflow', () => {
  const job = () =>
    (
      parse(readFileSync(path.join(repository, '.github/workflows/docker.yml'), 'utf8')) as {
        jobs: Record<
          string,
          {
            if?: string
            needs?: string[]
            permissions?: object
            steps: { uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown> }[]
          }
        >
      }
    ).jobs['mobile-delivery']!

  it('checks the mobile inputs once a release is created, with read access to the receipts', () => {
    const { if: condition, needs, permissions, steps } = job()
    expect({ condition, needs, permissions }).toEqual({
      condition: "${{ !cancelled() && needs.release.outputs.created == 'true' }}",
      needs: ['release'],
      permissions: { actions: 'write', contents: 'read', deployments: 'read' },
    })
    expect(steps[0]).toMatchObject({ uses: 'actions/checkout@v7', with: { ref: '${{ needs.release.outputs.sha }}', 'fetch-depth': 0 } })
  })

  it('tells the check which secrets exist without handing them over', () => {
    const check = job().steps.find(({ run }) => /mobileDeliveryPlan\.ts changed/.test(run ?? ''))
    const flags = Object.entries(check?.env ?? {}).filter(([name]) => name.startsWith('HAS_'))
    const delivery = parse(readFileSync(path.join(repository, '.github/workflows/mobile.yml'), 'utf8')) as {
      jobs: { readiness: { steps: { env?: Record<string, string> }[] } }
    }
    const readiness = delivery.jobs.readiness.steps.find(({ env }) => env?.HAS_EXPO_TOKEN)?.env
    expect(Object.fromEntries(flags)).toEqual(readiness)
    expect(JSON.stringify(job())).not.toMatch(/secrets\.\w+ *}}/)
  })

  it('dispatches main delivery of the released commit only when the check finds changes', () => {
    const dispatch = job().steps.find(({ run }) => /gh workflow run mobile\.yml/.test(run ?? ''))
    expect(dispatch).toMatchObject({
      if: "steps.mobile.outputs.changed == 'true'",
      env: { RELEASE_REVISION: '${{ needs.release.outputs.sha }}' },
    })
    expect(dispatch?.run).toMatch(/--ref main -f revision="\$RELEASE_REVISION" -f force_build=false$/)
  })
})

describe('the delivery workflow', () => {
  type Step = { if?: string; run?: string; uses?: string; with?: { kind?: string } }
  const steps = (
    parse(readFileSync(path.join(repository, '.github/workflows/mobile.yml'), 'utf8')) as { jobs: { deliver: { steps: Step[] } } }
  ).jobs.deliver.steps
  const index = (matches: (step: Step) => boolean) => steps.findIndex(matches)

  it('records an accepted OTA update in the step straight after publishing it', () => {
    const published = index(({ run }) => /\bupdate --platform\b/.test(run ?? ''))
    expect(published).toBeGreaterThanOrEqual(0)
    expect(steps[published + 1]).toMatchObject({ uses: './.github/actions/record-mobile-delivery', with: { kind: 'update' } })
    expect(steps[published + 1]?.if).toBe(steps[published]?.if)
  })

  it('verifies the built archive before uploading it', () => {
    const verified = index(({ run }) => /mobileDeliveryPlan\.ts verify\b/.test(run ?? ''))
    const uploaded = index(({ run }) => /\bfastlane\b.*\bupload\b/.test(run ?? ''))
    expect(verified).toBeGreaterThanOrEqual(0)
    expect(verified).toBeLessThan(uploaded)
  })
})
