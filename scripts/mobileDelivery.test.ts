import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, verify } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  appStoreVersions,
  checkIosAppVersion,
  deliveryMatrix,
  MOBILE_INPUTS,
  NOT_SHIPPED,
  REQUIRED_SECRETS,
  SHIPPED_INPUTS,
} from './mobileDelivery'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
type Step = { name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, string> }
type Job = { 'runs-on': string; if?: string; strategy?: Record<string, unknown>; env?: Record<string, string>; steps: Step[] }
type Workflow = {
  on: { pull_request?: { paths: string[] }; workflow_dispatch?: { inputs: Record<string, { default?: unknown }> } }
  env?: Record<string, string>
  jobs: Record<string, Job>
}
const workflow = (name: string) => parse(read(`.github/workflows/${name}`)) as Workflow

const allSecrets = Object.fromEntries([...new Set(Object.values(REQUIRED_SECRETS).flat())].map((name) => [name, true]))
const projectId = '00000000-0000-4000-8000-000000000000'

describe('deliveryMatrix', () => {
  it('delivers nothing and names every missing secret before the owner sets the stores up', () => {
    expect(deliveryMatrix({ main: true, secrets: {}, projectId: undefined })).toEqual({
      include: [],
      missing: {
        ios: [
          'mobile/app.json extra.eas.projectId (run eas init in mobile/)',
          'secret EXPO_TOKEN',
          'secret APP_STORE_CONNECT_KEY_ID',
          'secret APP_STORE_CONNECT_ISSUER_ID',
          'secret APP_STORE_CONNECT_KEY_BASE64',
        ],
        android: [
          'mobile/app.json extra.eas.projectId (run eas init in mobile/)',
          'secret EXPO_TOKEN',
          'secret GOOGLE_PLAY_SERVICE_ACCOUNT_JSON',
        ],
      },
    })
  })

  it('delivers a platform only once its own secrets exist', () => {
    const secrets = { EXPO_TOKEN: true, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: true }
    expect(deliveryMatrix({ main: true, secrets, projectId }).include).toEqual([
      { platform: 'android', channel: 'canary' },
      { platform: 'android', channel: 'stable' },
    ])
  })

  it('waits for the Expo project even when every secret exists', () => {
    expect(deliveryMatrix({ main: true, secrets: allSecrets, projectId: undefined }).include).toEqual([])
  })

  it('builds only canaries from a branch', () => {
    expect(deliveryMatrix({ main: false, secrets: allSecrets, projectId }).include).toEqual([
      { platform: 'ios', channel: 'canary' },
      { platform: 'android', channel: 'canary' },
    ])
  })
})

describe('the matrix command', () => {
  /** Runs `mobileDelivery.ts matrix` against an app config with the workflow's environment and returns its outputs and summary. */
  function matrix(env: Record<string, string>, expo: Record<string, unknown> = {}) {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'stlquest-mobile-matrix-'))
    const files = { GITHUB_OUTPUT: path.join(directory, 'output'), GITHUB_STEP_SUMMARY: path.join(directory, 'summary') }
    for (const file of Object.values(files)) writeFileSync(file, '')
    mkdirSync(path.join(directory, 'mobile'))
    writeFileSync(path.join(directory, 'mobile/app.json'), JSON.stringify({ expo }))
    const repository = path.resolve(import.meta.dirname, '..')
    const result = spawnSync(
      process.execPath,
      [path.join(repository, 'node_modules/tsx/dist/cli.mjs'), path.join(repository, 'scripts/mobileDelivery.ts'), 'matrix'],
      {
        cwd: directory,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, ...files, ...env },
      },
    )
    const output = Object.fromEntries(
      readFileSync(files.GITHUB_OUTPUT, 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.split(/=(.*)/s).slice(0, 2)),
    ) as Record<string, string>
    const summary = readFileSync(files.GITHUB_STEP_SUMMARY, 'utf8')
    rmSync(directory, { recursive: true, force: true })
    return { status: result.status, output, summary }
  }

  it('delivers nothing without an Expo project and says what the owner must add', () => {
    const { status, output, summary } = matrix({
      GITHUB_REF: 'refs/heads/main',
      ...Object.fromEntries(Object.keys(allSecrets).map((name) => [`HAS_${name}`, 'true'])),
    })
    expect(status).toBe(0)
    expect(output).toEqual({ platforms: '[]', channels: '[]' })
    expect(summary).toBe(
      '- ios skips until the owner adds: mobile/app.json extra.eas.projectId (run eas init in mobile/)\n' +
        '- android skips until the owner adds: mobile/app.json extra.eas.projectId (run eas init in mobile/)\n',
    )
  })

  it('reads each secret from its HAS_ flag', () => {
    const { summary } = matrix({ GITHUB_REF: 'refs/heads/main', HAS_EXPO_TOKEN: 'true', HAS_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'false' })
    expect(summary).toContain(
      'android skips until the owner adds: mobile/app.json extra.eas.projectId (run eas init in mobile/), secret GOOGLE_PLAY_SERVICE_ACCOUNT_JSON\n',
    )
    expect(summary).not.toContain('secret EXPO_TOKEN')
  })

  it('plans each platform that is set up', () => {
    const { output, summary } = matrix(
      { GITHUB_REF: 'refs/heads/main', HAS_EXPO_TOKEN: 'true', HAS_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'true' },
      { extra: { eas: { projectId } } },
    )
    expect(output).toEqual({ platforms: '["android"]', channels: '["canary","stable"]' })
    expect(summary).toContain('- ios skips until the owner adds: secret APP_STORE_CONNECT_KEY_ID')
  })

  it("keeps its outputs free of the lines GitHub masks from the Play service account's JSON", () => {
    const { output } = matrix(
      { GITHUB_REF: 'refs/heads/main', ...Object.fromEntries(Object.keys(allSecrets).map((name) => [`HAS_${name}`, 'true'])) },
      { extra: { eas: { projectId } } },
    )
    expect(Object.values(output).join('\n')).not.toMatch(/[{}]/)
  })
})

describe('checkIosAppVersion', () => {
  it.each([
    ['1.4.4', '1.4.4', 'READY_FOR_DISTRIBUTION'],
    ['1.4.3', '1.4.4', 'READY_FOR_DISTRIBUTION'],
    ['1.4', '1.4.1', 'PENDING_DEVELOPER_RELEASE'],
    ['1.9.0', '1.10.0', 'ACCEPTED'],
    ['1.4.4', '1.4.4', 'A_STATE_APPLE_ADDS_LATER'],
  ])('refuses to build %s once App Store Connect holds %s in %s', (appVersion, versionString, appVersionState) => {
    expect(() => checkIosAppVersion(appVersion, [{ versionString, appVersionState }])).toThrow(
      `App Store Connect already holds version ${versionString} (${appVersionState})`,
    )
  })

  it('tells the operator how to raise the version', () => {
    expect(() => checkIosAppVersion('1.0.0', [{ versionString: '1.0.0', appVersionState: 'READY_FOR_DISTRIBUTION' }])).toThrow(
      'Add a @stl.quest/mobile changeset',
    )
  })

  it.each([
    ['1.4.5', '1.4.4', 'READY_FOR_DISTRIBUTION'],
    ['1.10.0', '1.9.0', 'REPLACED_WITH_NEW_VERSION'],
    ['2.0', '1.9.9', 'ACCEPTED'],
    ['1.4.4', '1.4.4', 'PREPARE_FOR_SUBMISSION'],
    ['1.4.4', '1.4.4', 'WAITING_FOR_REVIEW'],
    ['1.4.4', '1.4.4', 'REJECTED'],
  ])('builds %s when App Store Connect holds %s in %s', (appVersion, versionString, appVersionState) => {
    expect(() => checkIosAppVersion(appVersion, [{ versionString, appVersionState }])).not.toThrow()
  })

  it('builds the first version of a new app', () => {
    expect(() => checkIosAppVersion('1.0.0', [])).not.toThrow()
  })
})

describe('appStoreVersions', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  let close: (() => void) | undefined
  afterEach(() => close?.())

  /** Answers like App Store Connect, and only to a token signed by the test's key for the test's key and issuer. */
  async function appStoreConnect(apps: { id: string; bundleId: string; versions: unknown[] }[]) {
    const authorized = (request: IncomingMessage) => {
      const [header, payload, signature] = (request.headers.authorization ?? '').replace(/^Bearer /, '').split('.')
      if (!header || !payload || !signature) return false
      const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>
      const claims = decode(payload)
      const now = Math.floor(Date.now() / 1000)
      return (
        verify(
          'sha256',
          Buffer.from(`${header}.${payload}`),
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          Buffer.from(signature, 'base64url'),
        ) &&
        decode(header).kid === 'KEY123' &&
        decode(header).alg === 'ES256' &&
        claims.iss === 'issuer-1' &&
        claims.aud === 'appstoreconnect-v1' &&
        typeof claims.exp === 'number' &&
        claims.exp > now &&
        claims.exp - now <= 1200
      )
    }
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost')
      const reply = (status: number, body: unknown) =>
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (!authorized(request)) return reply(401, { errors: [{ status: '401' }] })
      if (url.pathname === '/v1/apps')
        return reply(200, {
          data: apps.filter((app) => app.bundleId === url.searchParams.get('filter[bundleId]')).map(({ id }) => ({ id, type: 'apps' })),
        })
      const app = apps.find((candidate) => url.pathname === `/v1/apps/${candidate.id}/appStoreVersions`)
      if (app && url.searchParams.get('filter[platform]') === 'IOS') return reply(200, { data: app.versions })
      return reply(404, { errors: [{ status: '404' }] })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    close = () => server.close()
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  const credentials = { keyId: 'KEY123', issuerId: 'issuer-1', privateKey: pem, bundleId: 'quest.stl' }

  it('reads every iOS version of the app with its review state', async () => {
    const baseUrl = await appStoreConnect([
      {
        id: '42',
        bundleId: 'quest.stl',
        versions: [
          { type: 'appStoreVersions', id: 'v1', attributes: { versionString: '1.0.0', appVersionState: 'READY_FOR_DISTRIBUTION' } },
        ],
      },
    ])
    await expect(appStoreVersions({ ...credentials, baseUrl })).resolves.toEqual([
      { versionString: '1.0.0', appVersionState: 'READY_FOR_DISTRIBUTION' },
    ])
  })

  it('stops with the owner step when App Store Connect has no app for the bundle', async () => {
    const baseUrl = await appStoreConnect([])
    await expect(appStoreVersions({ ...credentials, baseUrl })).rejects.toThrow(
      'App Store Connect has no app with bundle identifier quest.stl',
    )
  })

  it('stops when App Store Connect refuses the key', async () => {
    const baseUrl = await appStoreConnect([])
    await expect(appStoreVersions({ ...credentials, keyId: 'OTHER', baseUrl })).rejects.toThrow('App Store Connect answered 401')
  })
})

/** Every file outside `mobile/` that the app's source reaches through relative imports, as repository paths. */
function sharedSourceTheAppImports() {
  const repository = path.resolve(import.meta.dirname, '..')
  const sources = (directory: string): string[] =>
    readdirSync(directory).flatMap((name) => {
      const file = path.join(directory, name)
      if (['node_modules', 'ios', 'android'].includes(name) || name.startsWith('.')) return []
      return statSync(file).isDirectory() ? sources(file) : /\.(tsx?|js)$/.test(name) && !/\.test\./.test(name) ? [file] : []
    })
  const resolve = (from: string, specifier: string) =>
    ['', '.ts', '.tsx', '.js', '/index.ts']
      .map((extension) => path.resolve(path.dirname(from), specifier) + extension)
      .find((file) => existsSync(file) && statSync(file).isFile())
  const queue = sources(path.join(repository, 'mobile'))
  const seen = new Set<string>()
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue
    seen.add(file)
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
      const imported = specifier && resolve(file, specifier)
      if (imported) queue.push(imported)
    }
  }
  return [...seen].map((file) => path.relative(repository, file)).filter((file) => !file.startsWith('mobile/'))
}

describe('delivery workflows', () => {
  it('digests every shared source file the app bundles, so a change to one publishes an update', () => {
    const shared = sharedSourceTheAppImports()
    expect(shared).toContain('src/contracts/nativeBridge.ts')
    expect(
      shared.filter((file) => !SHIPPED_INPUTS.some((input) => (input.endsWith('/') ? file.startsWith(input) : file === input))),
    ).toEqual([])
  })

  it('starts PR validation for every mobile input and nothing else', () => {
    const paths = workflow('mobile-validation.yml').on.pull_request?.paths
    expect(paths).toEqual([
      ...MOBILE_INPUTS.map((input) => (input.endsWith('/') ? `${input}**` : input)),
      ...NOT_SHIPPED.map((directory) => `!${directory}**`),
    ])
  })

  it('tells the delivery planner which secrets exist without handing them over', () => {
    const readiness = workflow('mobile.yml').jobs.readiness!
    const step = readiness.steps.find((candidate) => candidate.env?.HAS_EXPO_TOKEN)
    expect(step?.env).toMatchObject(
      Object.fromEntries(Object.keys(allSecrets).map((name) => [`HAS_${name}`, `\${{ secrets.${name} != '' }}`])),
    )
    expect(JSON.stringify(readiness)).not.toMatch(/secrets\.\w+ *}}/)
  })

  it('every toolchain pin follows the mobile version policy', () => {
    const policy = JSON.parse(read('mobile/toolchain.json')) as Record<string, string | number>
    const delivery = workflow('mobile.yml')
    const validation = workflow('mobile-validation.yml')
    const expo = (JSON.parse(read('mobile/package.json')) as { dependencies: Record<string, string> }).dependencies.expo
    expect({
      easCli: delivery.env?.EAS_CLI,
      documentedEasCli: [
        ...new Set([...read('docs/development/mobile-release.md').matchAll(/eas-cli@([\d.]+)/g)].map((match) => match[1])),
      ],
      fastlane: /^gem 'fastlane', '([^']+)'$/m.exec(read('Gemfile'))?.[1],
      expoSdk: Number(/(\d+)\./.exec(expo ?? '')?.[1]),
      deliveryRunner: delivery.jobs.deliver?.['runs-on'],
      validationRunners: [validation.jobs['ios-build']?.['runs-on'], validation.jobs['android-build']?.['runs-on']],
    }).toEqual({
      easCli: `eas-cli@${policy.easCli}`,
      documentedEasCli: [policy.easCli],
      fastlane: policy.fastlane,
      expoSdk: policy.expoSdk,
      deliveryRunner: `\${{ matrix.platform == 'ios' && '${policy.iosRunner}' || '${policy.androidRunner}' }}`,
      validationRunners: [policy.iosRunner, policy.androidRunner],
    })
  })

  it.each(['mobile.yml', 'mobile-validation.yml'])('leaves no workflow or job key in %s empty, which GitHub refuses', (name) => {
    const parsed = parse(read(`.github/workflows/${name}`)) as Record<string, unknown> & { jobs: Record<string, Record<string, unknown>> }
    const empty = [
      ...Object.entries(parsed)
        .filter(([, value]) => value === null)
        .map(([key]) => key),
      ...Object.entries(parsed.jobs).flatMap(([job, fields]) =>
        Object.entries(fields)
          .filter(([, value]) => value === null)
          .map(([key]) => `${job}.${key}`),
      ),
    ]
    expect(empty).toEqual([])
  })

  it('hands the Expo token only to the steps that call EAS', () => {
    const deliver = workflow('mobile.yml').jobs.deliver!
    const callers = deliver.steps.filter(({ run }) => /\b(build|update|env:exec)\b/.test(run ?? '') && /\$EAS_CLI/.test(run ?? ''))
    expect(callers).toHaveLength(3)
    expect(deliver.steps.filter(({ env }) => env?.EXPO_TOKEN)).toEqual(callers)
    expect(deliver.env).not.toHaveProperty('EXPO_TOKEN')
  })

  it('queues every dispatched delivery, so a branch canary cannot cancel a release waiting its turn', () => {
    expect(parse(read('.github/workflows/mobile.yml')).concurrency).toEqual({
      group: 'mobile-delivery',
      'cancel-in-progress': false,
      queue: 'max',
    })
  })

  it('runs one delivery at a time, since builds share remote build numbers and Play edits', () => {
    expect(workflow('mobile.yml').jobs.deliver!.strategy).toMatchObject({ 'max-parallel': 1 })
  })

  it('builds only what the receipts say changed unless the operator forces a build, so a retry repeats nothing', () => {
    expect(workflow('mobile.yml').on.workflow_dispatch!.inputs.force_build!.default).toBe(false)
  })

  it('runs the iOS archive checks on macOS, where they can read a real build', () => {
    const steps = workflow('mobile-validation.yml').jobs['ios-build']!.steps
    expect(steps.some(({ run }) => /vitest run scripts\/mobileArchive\.test\.ts/.test(run ?? ''))).toBe(true)
  })

  it("hands the iOS version check and the store upload the plan's resolved application ID, since app.json holds none", () => {
    const steps = workflow('mobile.yml').jobs.deliver!.steps
    const readers = steps.filter(({ run }) => /check-ios-version|bundle exec fastlane/.test(run ?? ''))
    expect(readers.map(({ env }) => env?.MOBILE_APPLICATION_ID)).toEqual([
      '${{ steps.plan.outputs.applicationId }}',
      '${{ steps.plan.outputs.applicationId }}',
    ])
    expect(read('fastlane/Fastfile')).not.toContain('app.json')
  })

  it('checks the iOS marketing version before it builds anything', () => {
    const steps = workflow('mobile.yml').jobs.deliver!.steps
    const checked = steps.findIndex(({ run }) => /mobileDelivery\.ts check-ios-version/.test(run ?? ''))
    const built = steps.findIndex(({ run }) => /\bbuild --platform\b/.test(run ?? ''))
    expect(checked).toBeGreaterThanOrEqual(0)
    expect(checked).toBeLessThan(built)
  })
})

describe('the Android upload lane', () => {
  const draftApp = 'Google Api Error: Invalid request - Only releases with status draft may be created on draft app.'

  /** Runs the Fastfile's Android lane with a Play upload that refuses each listed error in turn, and returns the uploads it tried. */
  function upload(channel: string, refusals: string[]) {
    const harness = `
      require 'json'
      $refusals = JSON.parse(ARGV[1])
      module UI; def self.important(_message); end; end
      def opt_out_usage; end
      def platform(name); yield if name == :android; end
      def lane(_name, &block); $lane = block; end
      def upload_to_play_store(**options)
        puts JSON.generate(options.slice(:track, :release_status))
        refusal = $refusals.shift
        raise refusal if refusal
      end
      load ARGV[0]
      $lane.call({ archive: 'app.aab', channel: ARGV[2] })
    `
    const fastfile = path.resolve(import.meta.dirname, '../fastlane/Fastfile')
    const result = spawnSync('ruby', ['-e', harness, fastfile, JSON.stringify(refusals), channel], {
      encoding: 'utf8',
      env: { ...process.env, MOBILE_APPLICATION_ID: 'quest.stl', GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}' },
    })
    const uploads = result.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, string>)
    return { status: result.status, uploads }
  }

  it('releases to closed testing at once when Play accepts it', () => {
    expect(upload('stable', [])).toEqual({ status: 0, uploads: [{ track: 'alpha', release_status: 'completed' }] })
  })

  it('leaves the release as a draft while Play treats the app as a draft', () => {
    expect(upload('stable', [draftApp])).toEqual({
      status: 0,
      uploads: [
        { track: 'alpha', release_status: 'completed' },
        { track: 'alpha', release_status: 'draft' },
      ],
    })
  })

  it('fails without a retry on any other Play error, so no receipt records it', () => {
    expect(upload('stable', ['Google Api Error: forbidden'])).toEqual({
      status: 1,
      uploads: [{ track: 'alpha', release_status: 'completed' }],
    })
  })

  it('fails when Play refuses the draft too', () => {
    expect(upload('stable', [draftApp, draftApp]).status).toBe(1)
  })
})
