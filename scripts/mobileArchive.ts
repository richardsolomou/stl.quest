import { execFileSync } from 'node:child_process'
import { z } from 'zod'

/** What a built archive must carry for the delivery plan that built it. */
export type ArchivePlan = { runtimeVersion: string; appVersion: string; applicationId: string; channel: string }

function checkArchive(platform: string, built: Record<string, string | undefined>, planned: Record<string, string>) {
  for (const [label, value] of Object.entries(planned))
    if (built[label] !== value)
      throw new Error(`Built ${platform} ${label} is ${built[label] ?? 'missing'}; the delivery plan expects ${value}`)
}

/** The one app at the top of an iOS archive's Payload, whatever its product name. */
function iosProduct(archive: string) {
  const apps = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8', maxBuffer: 64_000_000 })
    .split('\n')
    .flatMap((entry) => /^(Payload\/[^/]+\.app\/)Info\.plist$/.exec(entry)?.[1] ?? [])
  if (apps.length !== 1) throw new Error(`Expected exactly one app in the iOS archive, found ${apps.length}`)
  return apps[0]!
}

export function verifyIosArchive(archive: string, expected: ArchivePlan) {
  const product = iosProduct(archive)
  const entry = (file: string) => execFileSync('unzip', ['-p', archive, `${product}${file}`])
  const read = (file: string, key: string) =>
    execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', '-'], { input: entry(file), encoding: 'utf8' }).trim()
  const configuredRuntime = read('Expo.plist', 'EXUpdatesRuntimeVersion')
  checkArchive(
    'iOS',
    {
      runtime: configuredRuntime === 'file:fingerprint' ? entry('EXUpdates.bundle/fingerprint').toString().trim() : configuredRuntime,
      'app version': read('Info.plist', 'CFBundleShortVersionString'),
      'bundle identifier': read('Info.plist', 'CFBundleIdentifier'),
      'update channel': read('Expo.plist', 'EXUpdatesRequestHeaders.expo-channel-name'),
    },
    {
      runtime: expected.runtimeVersion,
      'app version': expected.appVersion,
      'bundle identifier': expected.applicationId,
      'update channel': expected.channel,
    },
  )
}

type XmlElement = { name: string; attributes: Map<string, string>; children: XmlElement[] }

/** Reads the protobuf XML (aapt2's `Resources.proto` `XmlNode`) that app bundles store their manifests in. */
function readProtoXml(bytes: Uint8Array) {
  const fields = (buffer: Uint8Array) => {
    const result: [number, Uint8Array][] = []
    let offset = 0
    const varint = () => {
      let value = 0
      for (let shift = 0; ; shift += 7) {
        const byte = buffer[offset++]
        if (byte === undefined) throw new Error('Truncated bundle manifest')
        value += (byte & 0x7f) * 2 ** shift
        if (byte < 0x80) return value
      }
    }
    while (offset < buffer.length) {
      const key = varint()
      const wireType = key % 8
      if (wireType === 0) varint()
      else if (wireType === 1) offset += 8
      else if (wireType === 5) offset += 4
      else if (wireType === 2) {
        const length = varint()
        result.push([Math.floor(key / 8), buffer.subarray(offset, offset + length)])
        offset += length
      } else throw new Error(`Unsupported protobuf wire type ${wireType} in the bundle manifest`)
    }
    return result
  }
  const text = (value: Uint8Array) => Buffer.from(value).toString('utf8')
  const element = (buffer: Uint8Array): XmlElement => {
    const node: XmlElement = { name: '', attributes: new Map(), children: [] }
    for (const [field, value] of fields(buffer)) {
      if (field === 3) node.name = text(value)
      else if (field === 4) {
        const attribute = new Map(fields(value))
        node.attributes.set(text(attribute.get(2) ?? new Uint8Array()), text(attribute.get(3) ?? new Uint8Array()))
      } else if (field === 5) {
        const child = new Map(fields(value)).get(1)
        if (child) node.children.push(element(child))
      }
    }
    return node
  }
  const root = new Map(fields(bytes)).get(1)
  if (!root) throw new Error('The bundle manifest has no root element')
  return element(root)
}

export function verifyAndroidBundle(bundle: string, expected: ArchivePlan & { targetSdk: number }) {
  const entry = (file: string) => execFileSync('unzip', ['-p', bundle, `base/${file}`], { maxBuffer: 64_000_000 })
  const manifest = readProtoXml(entry('manifest/AndroidManifest.xml'))
  const child = (parent: XmlElement | undefined, name: string) => parent?.children.filter((candidate) => candidate.name === name) ?? []
  const requestHeaders = child(child(manifest, 'application')[0], 'meta-data')
    .find((data) => data.attributes.get('name') === 'expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY')
    ?.attributes.get('value')
  checkArchive(
    'Android',
    {
      runtime: entry('assets/fingerprint').toString().trim(),
      'app version': manifest.attributes.get('versionName'),
      package: manifest.attributes.get('package'),
      'update channel':
        requestHeaders && z.object({ 'expo-channel-name': z.string() }).parse(JSON.parse(requestHeaders))['expo-channel-name'],
      'target API': child(manifest, 'uses-sdk')[0]?.attributes.get('targetSdkVersion'),
    },
    {
      runtime: expected.runtimeVersion,
      'app version': expected.appVersion,
      package: expected.applicationId,
      'update channel': expected.channel,
      'target API': String(expected.targetSdk),
    },
  )
}
