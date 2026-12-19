import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { verifyAndroidBundle, verifyIosArchive } from './mobileArchive'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'stlquest-mobile-archive-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function archive(name: string, files: Record<string, string | Buffer>) {
  const directory = mkdtempSync(path.join(root, 'archive-'))
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
    writeFileSync(path.join(directory, file), content)
  }
  execFileSync('zip', ['-q', '-r', path.join(root, name), '.'], { cwd: directory })
  return path.join(root, name)
}

const androidNamespace = 'http://schemas.android.com/apk/res/android'

/** One length-delimited protobuf field, the only wire type aapt2's XML messages need for names and values. */
function protoField(number: number, value: string | Buffer) {
  const bytes = typeof value === 'string' ? Buffer.from(value) : value
  const varint = (input: number) => {
    const out: number[] = []
    let rest = input
    while (rest > 127) {
      out.push((rest & 127) | 128)
      rest >>>= 7
    }
    return [...out, rest]
  }
  return Buffer.from([...varint(number * 8 + 2), ...varint(bytes.length), ...bytes])
}

/** An aapt2 `XmlElement`: name in field 3, attributes in field 4, child `XmlNode`s in field 5. */
function protoElement(name: string, attributes: Record<string, string>, children: Buffer[] = []) {
  return Buffer.concat([
    protoField(3, name),
    ...Object.entries(attributes).map(([key, value]) =>
      protoField(
        4,
        Buffer.concat([...(key === 'package' ? [] : [protoField(1, androidNamespace)]), protoField(2, key), protoField(3, value)]),
      ),
    ),
    ...children.map((child) => protoField(5, protoField(1, child))),
  ])
}

describe('verifyAndroidBundle', () => {
  const plan = { runtimeVersion: 'runtime-a', appVersion: '1.0.0', applicationId: 'quest.example', channel: 'canary', targetSdk: 36 }

  function bundle(built: Partial<typeof plan> = {}) {
    const value = { ...plan, ...built }
    const manifest = protoElement('manifest', { package: value.applicationId, versionName: value.appVersion }, [
      protoElement('uses-sdk', { minSdkVersion: '24', targetSdkVersion: String(value.targetSdk) }),
      protoElement('application', { name: '.MainApplication' }, [
        protoElement('meta-data', { name: 'expo.modules.updates.ENABLED', value: 'true' }),
        protoElement('meta-data', {
          name: 'expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY',
          value: JSON.stringify({ 'expo-channel-name': value.channel }),
        }),
      ]),
    ])
    return archive('app.aab', {
      'base/assets/fingerprint': value.runtimeVersion,
      'base/manifest/AndroidManifest.xml': protoField(1, manifest),
    })
  }

  it('accepts a bundle built for the plan', () => {
    expect(() => verifyAndroidBundle(bundle(), plan)).not.toThrow()
  })

  it.each([
    ['runtime', { runtimeVersion: 'runtime-b' }],
    ['app version', { appVersion: '1.1.0' }],
    ['package', { applicationId: 'quest.other' }],
    ['update channel', { channel: 'stable' }],
    ['target API', { targetSdk: 35 }],
  ])('rejects a bundle built with another %s', (label, built) => {
    expect(() => verifyAndroidBundle(bundle(built), plan)).toThrow(`Built Android ${label}`)
  })
})

/** An XML property list of strings and nested dictionaries, as `plutil` reads it. */
function plist(values: Record<string, unknown>) {
  const value = (item: unknown): string =>
    typeof item === 'string'
      ? `<string>${item}</string>`
      : `<dict>${Object.entries(item as Record<string, unknown>)
          .map(([key, entry]) => `<key>${key}</key>${value(entry)}`)
          .join('')}</dict>`
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${value(values)}</plist>\n`
}

describe('verifyIosArchive', () => {
  const plan = { runtimeVersion: 'runtime-a', appVersion: '1.0.0', applicationId: 'quest.example', channel: 'canary' }

  /** A product whose name differs from the app's, as Expo derives it from the display name. */
  function ipa(built: Partial<typeof plan> & { configuredRuntime?: string; fingerprint?: string } = {}) {
    const value = { ...plan, ...built }
    return archive('app.ipa', {
      'Payload/Renamed.app/Info.plist': plist({ CFBundleShortVersionString: value.appVersion, CFBundleIdentifier: value.applicationId }),
      'Payload/Renamed.app/Expo.plist': plist({
        EXUpdatesRuntimeVersion: value.configuredRuntime ?? value.runtimeVersion,
        EXUpdatesRequestHeaders: { 'expo-channel-name': value.channel },
      }),
      ...(value.fingerprint ? { 'Payload/Renamed.app/EXUpdates.bundle/fingerprint': value.fingerprint } : {}),
    })
  }

  it.each([[[]], [['One.app', 'Two.app']]])('rejects an archive holding %j apps', (apps) => {
    const file = archive('app.ipa', {
      'Symbols/app.symbols': 'symbols',
      ...Object.fromEntries(apps.map((app) => [`Payload/${app}/Info.plist`, plist({})])),
    })
    expect(() => verifyIosArchive(file, plan)).toThrow('exactly one app')
  })

  // Property lists are read with plutil, which only macOS has; PR validation also runs this check on a real build there.
  describe.runIf(process.platform === 'darwin')('on macOS', () => {
    it('accepts an archive built for the plan whatever its product is named', () => {
      expect(() => verifyIosArchive(ipa(), plan)).not.toThrow()
    })

    it.each([
      [{ fingerprint: 'runtime-a' }, null],
      [{ fingerprint: 'runtime-b' }, 'Built iOS runtime'],
      [{}, 'fingerprint'],
    ])('reads the runtime from the fingerprint file an archive configures (%j)', (built, error) => {
      const verify = () => verifyIosArchive(ipa({ configuredRuntime: 'file:fingerprint', ...built }), plan)
      if (error) expect(verify).toThrow(error)
      else expect(verify).not.toThrow()
    })

    it.each([
      ['runtime', { runtimeVersion: 'runtime-b' }],
      ['app version', { appVersion: '1.1.0' }],
      ['bundle identifier', { applicationId: 'quest.other' }],
      ['update channel', { channel: 'stable' }],
    ])('rejects an archive built with another %s', (label, built) => {
      expect(() => verifyIosArchive(ipa(built), plan)).toThrow(`Built iOS ${label}`)
    })
  })
})
