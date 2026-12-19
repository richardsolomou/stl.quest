import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { mobileInputDigest, mobileInputFingerprint, planMobileDelivery } from './mobileDeliveryPlan'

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
