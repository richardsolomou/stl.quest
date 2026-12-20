/**
 * Runs the slicer engine on one model with one quoting preset and reads back its estimate. The engine slices into a
 * fresh scratch folder that is deleted afterwards: the toolpaths it writes there only feed the estimate and never leave
 * the worker. Node runs this file directly, so it uses only erasable TypeScript.
 */

import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

export const PROFILE_KINDS = ['machine', 'process', 'filament'] as const
export type ProfileKind = (typeof PROFILE_KINDS)[number]
export type Profile = Record<string, unknown>
export type Profiles = Record<ProfileKind, Profile>

/** The codes STL Quest takes for an estimate the worker could not make. */
export type FailureCode = 'unsupported_model' | 'invalid_preset' | 'timeout' | 'out_of_memory' | 'engine_error'

/** Why an estimate could not be made, in the shape STL Quest stores it. */
export class EstimateFailure extends Error {
  code: FailureCode
  constructor(code: FailureCode, detail: string) {
    super(detail)
    this.code = code
  }
}

/**
 * Settings that make the engine run a program, load a plugin, read a file outside the job, or reach a printer or host.
 * A preset never needs them to estimate, so they are dropped before the engine sees it, whatever the operator exported:
 * post-processing scripts and pipeline plugins run code, the custom bed files name paths on the operator's computer,
 * and the print host settings address a printer.
 */
export const DROPPED_SETTINGS = [
  'post_process',
  'slicing_pipeline_plugin',
  'plugins',
  'bed_custom_model',
  'bed_custom_texture',
  'print_host',
  'print_host_webui',
  'printhost_apikey',
  'printhost_cafile',
  'printhost_password',
  'printhost_port',
  'printhost_user',
  'printhost_authorization_type',
  'printhost_ssl_ignore_revoke',
  'host_type',
  'printer_agent',
  'physical_printer_preset',
] as const

/** How deep an `inherits` chain may go before it is taken for a loop. */
const MAX_INHERITANCE_DEPTH = 16

type VendorIndex = { vendor: string; presets: Record<ProfileKind, Map<string, string>> }

/**
 * The engine's own presets, by vendor, kind, and name, from each vendor's index file in the engine's profile folder.
 * A preset is read only when an operator's profile inherits from it.
 */
export class EnginePresets {
  root: string
  vendors: VendorIndex[]
  constructor(root: string, vendors: VendorIndex[]) {
    this.root = root
    this.vendors = vendors
  }

  static async load(root: string) {
    const vendors: VendorIndex[] = []
    for (const entry of (await fs.readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const vendor = entry.name.slice(0, -'.json'.length)
      const index = parseJson(await fs.readFile(path.join(root, entry.name), 'utf8')) as Record<string, unknown>
      const presets = { machine: new Map(), process: new Map(), filament: new Map() } as VendorIndex['presets']
      for (const kind of PROFILE_KINDS) {
        const list = index[`${kind}_list`]
        if (!Array.isArray(list)) continue
        for (const item of list as { name?: unknown; sub_path?: unknown }[]) {
          if (typeof item?.name === 'string' && typeof item.sub_path === 'string') presets[kind].set(item.name, item.sub_path)
        }
      }
      vendors.push({ vendor, presets })
    }
    if (!vendors.length) throw new Error(`no engine presets in ${root}`)
    return new EnginePresets(root, vendors)
  }

  /** The vendors with an engine preset of `kind` named `name`. */
  vendorsWith(kind: ProfileKind, name: string) {
    return this.vendors.filter(({ presets }) => presets[kind].has(name))
  }

  async read(vendor: VendorIndex, kind: ProfileKind, name: string): Promise<Profile> {
    const file = path.resolve(this.root, vendor.vendor, vendor.presets[kind].get(name)!)
    // An index entry naming a file outside its vendor's folder is never followed.
    if (!file.startsWith(path.resolve(this.root, vendor.vendor) + path.sep)) throw new Error(`engine preset ${name} is outside its folder`)
    try {
      return parseJson(await fs.readFile(file, 'utf8')) as Profile
    } catch {
      throw new EstimateFailure('engine_error', `the engine preset ${name} cannot be read`)
    }
  }
}

/**
 * One profile of a preset as the engine loads it: every setting it inherits from the engine's own presets, overlaid
 * with its own, without `inherits`, and without the settings in `DROPPED_SETTINGS`. A profile the operator exported
 * names the engine preset it inherits from; its chain is followed within that preset's vendor, and a filament may
 * inherit from the engine's shared filament library.
 */
export async function resolveProfile(kind: ProfileKind, profile: unknown, presets: EnginePresets) {
  if (!isProfile(profile)) throw new EstimateFailure('invalid_preset', `the ${kind} profile is not a JSON object`)
  const chain: Profile[] = [profile]
  let vendor: VendorIndex | undefined
  let parent = inheritsOf(profile)
  while (parent) {
    if (chain.length > MAX_INHERITANCE_DEPTH) throw new EstimateFailure('invalid_preset', `the ${kind} profile inherits too deeply`)
    const found = vendor && vendor.presets[kind].has(parent) ? [vendor] : candidates(presets, kind, parent, vendor)
    if (found.length !== 1)
      throw new EstimateFailure(
        'invalid_preset',
        found.length
          ? `the ${kind} profile inherits "${parent}", which more than one vendor's presets name`
          : `the ${kind} profile inherits "${parent}", which this engine does not have`,
      )
    vendor = found[0]
    const preset = await presets.read(vendor, kind, parent)
    chain.push(preset)
    parent = inheritsOf(preset)
  }
  const resolved: Profile = {}
  for (const layer of chain.toReversed()) Object.assign(resolved, layer)
  delete resolved.inherits
  const dropped = DROPPED_SETTINGS.filter((key) => key in resolved)
  for (const key of dropped) delete resolved[key]
  if (typeof resolved.type === 'string' && resolved.type !== kind)
    throw new EstimateFailure('invalid_preset', `the ${kind} profile is a ${resolved.type} profile`)
  return { profile: resolved, dropped }
}

/** Where a chain looks for `name` outside its own vendor: anywhere at first, then only the shared filament library. */
function candidates(presets: EnginePresets, kind: ProfileKind, name: string, vendor: VendorIndex | undefined) {
  const found = presets.vendorsWith(kind, name)
  if (!vendor) return found
  return found.filter((candidate) => kind === 'filament' && candidate.vendor === 'OrcaFilamentLibrary')
}

function isProfile(value: unknown): value is Profile {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function inheritsOf(profile: Profile) {
  return typeof profile.inherits === 'string' && profile.inherits.trim() ? profile.inherits.trim() : undefined
}

export type EngineLimits = { timeoutMs: number; memoryBytes: number }

/** How the engine runs; the tests swap the clock and the memory reading for their own. */
export type EngineRunner = {
  command: string
  limits: EngineLimits
  /** How often the engine's memory is read. */
  sampleMs?: number
  /** The resident memory of the engine's process group, in bytes. */
  residentBytes?: (processGroup: number) => Promise<number>
  /** Aborts the run as timed out; defaults to a timer of `limits.timeoutMs`. */
  deadline?: AbortSignal
}

export type Estimate = { seconds: number; grams: number; engineVersion?: string }

/**
 * Slices `modelFile` with the resolved profiles in `scratch`, which the caller made empty and deletes afterwards, and
 * reads the engine's estimate for its one plate. The engine sees no environment of the worker's, so never its token,
 * and it is killed with its whole process group when it runs past the time limit or its memory passes the cap.
 */
export async function runEngine(runner: EngineRunner, scratch: string, modelFile: string, profiles: Profiles): Promise<Estimate> {
  const files = Object.fromEntries(PROFILE_KINDS.map((kind) => [kind, path.join(scratch, `${kind}.json`)])) as Record<ProfileKind, string>
  for (const kind of PROFILE_KINDS) await fs.writeFile(files[kind], JSON.stringify(profiles[kind]))
  const out = path.join(scratch, 'out')
  await fs.mkdir(out)
  const home = path.join(scratch, 'home')
  await fs.mkdir(home)
  const args = [
    '--load-settings',
    `${files.machine};${files.process}`,
    '--load-filaments',
    files.filament,
    '--slice',
    '1',
    '--export-3mf',
    'estimate.3mf',
    '--outputdir',
    out,
    modelFile,
  ]
  const exit = await supervise(runner, scratch, args, { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, TMPDIR: home, LC_ALL: 'C' })
  const result = await readJson(path.join(out, 'result.json'))
  const returnCode = typeof result?.return_code === 'number' ? result.return_code : undefined
  if (exit.killed === 'timeout')
    throw new EstimateFailure('timeout', `the engine ran past ${Math.round(runner.limits.timeoutMs / 1_000)} s`)
  if (exit.killed === 'memory')
    throw new EstimateFailure('out_of_memory', `the engine used more than ${Math.round(runner.limits.memoryBytes / 2 ** 20)} MiB`)
  // Killed by no one here: the container's memory limit is what stops an engine this way.
  if (exit.signal === 'SIGKILL')
    throw new EstimateFailure('out_of_memory', 'the engine was killed, most likely by the container memory limit')
  if (exit.code !== 0 || (returnCode !== undefined && returnCode !== 0)) {
    const reason = typeof result?.error_string === 'string' && result.error_string ? result.error_string : exit.output
    throw new EstimateFailure(failureCodeFor(returnCode), detailOf(reason, scratch) || `the engine exited with ${exit.signal ?? exit.code}`)
  }
  let archive: Buffer
  try {
    archive = await fs.readFile(path.join(out, 'estimate.3mf'))
  } catch {
    throw new EstimateFailure('engine_error', 'the engine wrote no sliced project')
  }
  const sliceInfo = readZipEntry(archive, 'Metadata/slice_info.config')
  if (!sliceInfo) throw new EstimateFailure('engine_error', 'the sliced project has no slice information')
  return plateEstimate(sliceInfo.toString('utf8'))
}

/** A failure code for the engine's `result.json` return code, from the codes its CLI defines. */
export function failureCodeFor(returnCode: number | undefined): FailureCode {
  switch (returnCode) {
    case -14:
      return 'out_of_memory'
    case -58:
      return 'timeout'
    case -6: // the model cannot be parsed
    case -50: // nothing on the plate is printable and inside the print volume
    case -52: // the model reaches over the bed's edge
    case -59: // too many triangles
    case -60:
    case -102: // toolpaths in an unprintable area
      return 'unsupported_model'
    case -5: // a profile cannot be parsed
    case -7: // not an FFF printer
    case -17:
    case -19:
    case -20:
    case -51: // the settings do not validate
    case -61:
    case -62:
    case -65:
    case -66:
    case -67:
    case -68:
    case -69:
      return 'invalid_preset'
    default:
      return 'engine_error'
  }
}

/**
 * The estimate of plate 1 in a sliced project's `slice_info.config`: its predicted seconds, its weight in grams for
 * every filament together, and the engine version its header names.
 */
export function plateEstimate(xml: string): Estimate {
  const plate = /<plate>([\s\S]*?)<\/plate>/.exec(xml)?.[1]
  // A missing or empty value is no number, where Number('') would read it as zero.
  const metadata = (key: string) => {
    const value = plate && new RegExp(`<metadata key="${key}" value="([^"]*)"`).exec(plate)?.[1]?.trim()
    return value ? Number(value) : Number.NaN
  }
  const seconds = metadata('prediction')
  const grams = metadata('weight')
  if (!Number.isFinite(seconds) || seconds <= 0) throw new EstimateFailure('engine_error', 'the engine predicted no print time')
  if (!Number.isFinite(grams) || grams < 0) throw new EstimateFailure('engine_error', 'the engine estimated no filament weight')
  const engineVersion = /<header_item key="OrcaSlicer-Version" value="([^"]+)"/.exec(xml)?.[1]
  return { seconds, grams, ...(engineVersion && { engineVersion }) }
}

type Exit = { code: number | null; signal: NodeJS.Signals | null; killed?: 'timeout' | 'memory'; output: string }

/** The last output the engine wrote, kept for a failure's detail. */
const OUTPUT_TAIL_BYTES = 4_096

async function supervise(runner: EngineRunner, cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<Exit> {
  const child = spawn(runner.command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL_BYTES)
  }
  child.stdout.on('data', keep)
  child.stderr.on('data', keep)
  let killed: Exit['killed']
  const kill = (reason: NonNullable<Exit['killed']>) => {
    if (killed || child.pid === undefined) return
    killed = reason
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // The group already exited.
    }
  }
  const deadline = runner.deadline ?? AbortSignal.timeout(runner.limits.timeoutMs)
  const onDeadline = () => kill('timeout')
  if (deadline.aborted) onDeadline()
  else deadline.addEventListener('abort', onDeadline, { once: true })
  const readResident = runner.residentBytes ?? residentBytes
  let sampling = false
  // The first reading is taken as the engine starts, then one every `sampleMs`.
  const sample = () => {
    if (sampling || child.pid === undefined) return
    sampling = true
    readResident(child.pid)
      .then((bytes) => {
        if (bytes > runner.limits.memoryBytes) kill('memory')
      })
      .catch(() => {})
      .finally(() => {
        sampling = false
      })
  }
  sample()
  const sampler = setInterval(sample, runner.sampleMs ?? 250)
  try {
    return await new Promise<Exit>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal, ...(killed && { killed }), output }))
    })
  } finally {
    clearInterval(sampler)
    deadline.removeEventListener('abort', onDeadline)
  }
}

/** The resident memory of every process in `processGroup`, read from `/proc`. */
export async function residentBytes(processGroup: number) {
  let total = 0
  for (const entry of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const stat = await fs.readFile(`/proc/${entry}/stat`, 'utf8')
      // The fields after the command name, which is in parentheses and may hold spaces: state, ppid, pgrp, ….
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      if (Number(fields[2]) !== processGroup) continue
      const status = await fs.readFile(`/proc/${entry}/status`, 'utf8')
      total += Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * 1_024
    } catch {
      // The process exited while it was being read.
    }
  }
  return total
}

/** Parses JSON, past the byte order mark some of the engine's own preset files start with. */
function parseJson(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, ''))
}

async function readJson(file: string) {
  try {
    return parseJson(await fs.readFile(file, 'utf8')) as Record<string, unknown>
  } catch {
    return undefined
  }
}

/** A failure's detail: the last line that says something, without the scratch folder's path, within STL Quest's limit. */
function detailOf(text: string, scratch: string) {
  const lines = text
    .split(scratch)
    .join('')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/XDG_RUNTIME_DIR/.test(line))
  return (lines.at(-1) ?? '').slice(0, 500)
}

/**
 * One entry of a ZIP archive, such as a 3MF, by its name: stored or deflated, read through the central directory.
 * Undefined when the archive has no such entry.
 */
export function readZipEntry(archive: Buffer, name: string): Buffer | undefined {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new EstimateFailure('engine_error', 'the sliced project is not a ZIP archive')
  const entries = archive.readUInt16LE(end + 10)
  let offset = archive.readUInt32LE(end + 16)
  for (let index = 0; index < entries; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) break
    const method = archive.readUInt16LE(offset + 10)
    const compressedSize = archive.readUInt32LE(offset + 20)
    const nameLength = archive.readUInt16LE(offset + 28)
    const extraLength = archive.readUInt16LE(offset + 30)
    const commentLength = archive.readUInt16LE(offset + 32)
    const local = archive.readUInt32LE(offset + 42)
    const entryName = archive.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (entryName !== name) continue
    const data = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
    const bytes = archive.subarray(data, data + compressedSize)
    if (method === 0) return bytes
    if (method === 8) return inflateRawSync(bytes)
    throw new EstimateFailure('engine_error', `the sliced project compresses ${name} in an unknown way`)
  }
  return undefined
}
