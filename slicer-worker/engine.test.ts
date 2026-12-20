import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DROPPED_SETTINGS,
  EnginePresets,
  EstimateFailure,
  failureCodeFor,
  plateEstimate,
  readZipEntry,
  residentBytes,
  resolveProfile,
  runEngine,
  type EngineRunner,
} from './engine'

const sliceInfo = await fs.readFile(path.join(import.meta.dirname, 'testdata', 'slice_info.config'), 'utf8')

let temp: string
beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'slicer-engine-test-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await fs.rm(temp, { recursive: true, force: true })
})

/** An engine profile folder with each vendor's index file and the presets it lists. */
async function presetTree(vendors: Record<string, Partial<Record<'machine' | 'process' | 'filament', Record<string, unknown>[]>>>) {
  const root = path.join(temp, 'profiles')
  for (const [vendor, kinds] of Object.entries(vendors)) {
    const index: Record<string, { name: string; sub_path: string }[]> = {}
    for (const [kind, presets] of Object.entries(kinds)) {
      await fs.mkdir(path.join(root, vendor, kind), { recursive: true })
      index[`${kind}_list`] = []
      for (const preset of presets!) {
        const subPath = `${kind}/${String(preset.name)}.json`
        await fs.writeFile(path.join(root, vendor, subPath), JSON.stringify(preset))
        index[`${kind}_list`].push({ name: String(preset.name), sub_path: subPath })
      }
    }
    await fs.writeFile(path.join(root, `${vendor}.json`), JSON.stringify({ name: vendor, ...index }))
  }
  return await EnginePresets.load(root)
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  expect(error).toBeInstanceOf(EstimateFailure)
  return { code: (error as EstimateFailure).code, detail: (error as EstimateFailure).message }
}

describe('resolveProfile', () => {
  it('overlays an exported profile on the chain of engine presets it inherits, and drops every setting that runs or reaches something', async () => {
    const presets = await presetTree({
      Vendor: {
        process: [
          {
            type: 'process',
            name: 'common',
            layer_height: '0.3',
            wall_loops: '2',
            post_process: ['/bin/sh evil'],
            print_host: 'printer.local',
          },
          { type: 'process', name: 'Standard @Vendor', inherits: 'common', layer_height: '0.2', instantiation: 'true' },
        ],
      },
    })
    const { profile, dropped } = await resolveProfile(
      'process',
      {
        type: 'process',
        name: 'Mine',
        from: 'User',
        inherits: 'Standard @Vendor',
        wall_loops: '3',
        slicing_pipeline_plugin: ['p;1;slicing-pipeline'],
      },
      presets,
    )
    expect(profile).toEqual({ type: 'process', name: 'Mine', from: 'User', layer_height: '0.2', wall_loops: '3', instantiation: 'true' })
    expect(dropped).toEqual(['post_process', 'slicing_pipeline_plugin', 'print_host'])
  })

  it('reads engine presets and indexes that start with a byte order mark, and reports one it cannot read', async () => {
    await presetTree({ Vendor: { process: [{ type: 'process', name: 'common', layer_height: '0.3' }] } })
    const root = path.join(temp, 'profiles')
    for (const file of [path.join(root, 'Vendor.json'), path.join(root, 'Vendor', 'process', 'common.json')])
      await fs.writeFile(file, `\uFEFF${await fs.readFile(file, 'utf8')}`)
    const presets = await EnginePresets.load(root)
    expect((await resolveProfile('process', { name: 'Mine', inherits: 'common' }, presets)).profile).toEqual({
      type: 'process',
      name: 'Mine',
      layer_height: '0.3',
    })
    await fs.writeFile(path.join(root, 'Vendor', 'process', 'common.json'), '{ not json')
    expect(await failure(resolveProfile('process', { name: 'Mine', inherits: 'common' }, presets))).toEqual({
      code: 'engine_error',
      detail: 'the engine preset common cannot be read',
    })
  })

  it('takes a profile with nothing to inherit as it is, less the dropped settings', async () => {
    const presets = await presetTree({ Vendor: { machine: [{ name: 'unused' }] } })
    const flat = Object.fromEntries(DROPPED_SETTINGS.map((key) => [key, 'x']))
    expect(await resolveProfile('machine', { type: 'machine', name: 'Flat', ...flat, inherits: ' ' }, presets)).toEqual({
      profile: { type: 'machine', name: 'Flat' },
      dropped: [...DROPPED_SETTINGS],
    })
  })

  it('follows a chain within the vendor it started in, and a filament may reach the shared filament library', async () => {
    const presets = await presetTree({
      OrcaFilamentLibrary: { filament: [{ name: 'base pla', filament_density: '1.24' }] },
      Other: { filament: [{ name: 'vendor pla', filament_density: '9' }] },
      Vendor: {
        filament: [
          { name: 'vendor pla', inherits: 'base pla', nozzle_temperature: '220' },
          { name: 'PLA @Vendor', inherits: 'vendor pla' },
        ],
      },
    })
    expect((await resolveProfile('filament', { inherits: 'PLA @Vendor' }, presets)).profile).toEqual({
      name: 'PLA @Vendor',
      filament_density: '1.24',
      nozzle_temperature: '220',
    })
  })

  it('refuses a machine chain that leaves its vendor', async () => {
    const presets = await presetTree({
      A: { machine: [{ name: 'A1', inherits: 'common' }] },
      B: { machine: [{ name: 'common' }] },
    })
    expect(await failure(resolveProfile('machine', { inherits: 'A1' }, presets))).toEqual({
      code: 'invalid_preset',
      detail: 'the machine profile inherits "common", which this engine does not have',
    })
  })

  it('refuses a parent that several vendors name, or that the engine lacks', async () => {
    const presets = await presetTree({ A: { process: [{ name: 'common' }] }, B: { process: [{ name: 'common' }] } })
    expect(await failure(resolveProfile('process', { inherits: 'common' }, presets))).toEqual({
      code: 'invalid_preset',
      detail: 'the process profile inherits "common", which more than one vendor\'s presets name',
    })
    expect((await failure(resolveProfile('process', { inherits: 'missing' }, presets))).code).toBe('invalid_preset')
  })

  it('refuses a loop, another kind of profile, and anything but an object', async () => {
    const presets = await presetTree({
      V: {
        process: [
          { name: 'a', inherits: 'b' },
          { name: 'b', inherits: 'a' },
        ],
      },
    })
    expect(await failure(resolveProfile('process', { inherits: 'a' }, presets))).toEqual({
      code: 'invalid_preset',
      detail: 'the process profile inherits too deeply',
    })
    expect(await failure(resolveProfile('filament', { type: 'machine' }, presets))).toEqual({
      code: 'invalid_preset',
      detail: 'the filament profile is a machine profile',
    })
    for (const value of [null, [], 'text'])
      expect(await failure(resolveProfile('machine', value, presets))).toEqual({
        code: 'invalid_preset',
        detail: 'the machine profile is not a JSON object',
      })
  })

  it('never reads an index entry that points outside its vendor folder', async () => {
    const root = path.join(temp, 'profiles')
    await fs.mkdir(path.join(root, 'V'), { recursive: true })
    await fs.writeFile(path.join(temp, 'secret.json'), '{"leaked":true}')
    await fs.writeFile(path.join(root, 'V.json'), JSON.stringify({ process_list: [{ name: 'p', sub_path: '../../secret.json' }] }))
    await expect(resolveProfile('process', { inherits: 'p' }, await EnginePresets.load(root))).rejects.toThrow('outside its folder')
  })

  it('needs at least one vendor', async () => {
    await expect(EnginePresets.load(temp)).rejects.toThrow('no engine presets')
  })
})

describe('plateEstimate', () => {
  it('reads plate 1’s predicted seconds, total grams, and the engine version from a real sliced project', () => {
    expect(plateEstimate(sliceInfo)).toEqual({ seconds: 2430, grams: 24.89, engineVersion: '2.5.4' })
  })

  it('refuses a plate with no prediction or weight', () => {
    expect(() => plateEstimate(sliceInfo.replace('key="prediction" value="2430"', 'key="prediction" value="0"'))).toThrow('no print time')
    expect(() => plateEstimate(sliceInfo.replace('key="weight" value="24.89"', 'key="weight" value=""'))).toThrow('no filament weight')
    expect(() => plateEstimate('<config></config>')).toThrow('no print time')
  })
})

/** A ZIP archive of `entries`, each deflated or stored. */
function zip(entries: { name: string; data: Buffer; deflate?: boolean }[]) {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const { name, data, deflate } of entries) {
    const body = deflate ? deflateRawSync(data) : data
    const nameBytes = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(deflate ? 8 : 0, 8)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(deflate ? 8 : 0, 10)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, body)
    centrals.push(central, nameBytes)
    offset += 30 + nameBytes.length + body.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

describe('readZipEntry', () => {
  it('reads a deflated or stored entry by name, and nothing for a name it lacks', () => {
    const archive = zip([
      { name: 'Metadata/plate_1.gcode', data: Buffer.from('G1 X0') },
      { name: 'Metadata/slice_info.config', data: Buffer.from(sliceInfo), deflate: true },
    ])
    expect(readZipEntry(archive, 'Metadata/slice_info.config')?.toString()).toBe(sliceInfo)
    expect(readZipEntry(archive, 'Metadata/plate_1.gcode')?.toString()).toBe('G1 X0')
    expect(readZipEntry(archive, 'missing')).toBeUndefined()
  })

  it('refuses what is not a ZIP archive', () => {
    expect(() => readZipEntry(Buffer.from('not a zip'), 'x')).toThrow('not a ZIP archive')
  })
})

describe('failureCodeFor', () => {
  it('names the model, the preset, time, or memory from the engine’s return code, and the engine otherwise', () => {
    expect([-50, -52, -6, -59].map(failureCodeFor)).toEqual(Array(4).fill('unsupported_model'))
    expect([-5, -17, -19, -51].map(failureCodeFor)).toEqual(Array(4).fill('invalid_preset'))
    expect([failureCodeFor(-14), failureCodeFor(-58)]).toEqual(['out_of_memory', 'timeout'])
    expect([failureCodeFor(-100), failureCodeFor(1), failureCodeFor(undefined)]).toEqual(Array(3).fill('engine_error'))
  })
})

/**
 * A stand-in engine, run by this Node: what it does comes from the model file's text. It records its arguments and
 * environment next to the model, and as `ok` writes a sliced project for plate 1.
 */
async function fakeEngine() {
  const file = path.join(temp, 'engine.mjs')
  const archive = zip([{ name: 'Metadata/slice_info.config', data: Buffer.from(sliceInfo), deflate: true }]).toString('base64')
  await fs.writeFile(
    file,
    [
      `#!${process.execPath}`,
      "import fs from 'node:fs'",
      "import path from 'node:path'",
      'const args = process.argv.slice(2)',
      "const out = args[args.indexOf('--outputdir') + 1]",
      'const model = args.at(-1)',
      "const mode = fs.readFileSync(model, 'utf8')",
      "fs.writeFileSync(path.join(path.dirname(model), 'seen.json'), JSON.stringify({ args, env: process.env, cwd: process.cwd(), profiles: ['machine', 'process', 'filament'].map((kind) => JSON.parse(fs.readFileSync(path.join(path.dirname(model), kind + '.json'), 'utf8'))) }))",
      "const result = (code, error) => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ return_code: code, error_string: error }))",
      "if (mode === 'ok') { result(0, 'Success.'); fs.writeFileSync(path.join(out, 'estimate.3mf'), Buffer.from(process.env.ARCHIVE ?? '" +
        archive +
        "', 'base64')) }",
      "else if (mode === 'outside') { result(-50, 'warning\\nNo object fits ' + path.dirname(model) + '/model.stl\\nerror: XDG_RUNTIME_DIR is invalid'); process.exit(1) }",
      "else if (mode === 'no-project') result(0, 'Success.')",
      "else if (mode === 'crash') { console.error('segfault in slicing'); process.exit(3) }",
      "else if (mode === 'killed') process.kill(process.pid, 'SIGKILL')",
      "else if (mode === 'hang') { console.log('started'); setInterval(() => {}, 1000) }",
    ].join('\n'),
    { mode: 0o755 },
  )
  return file
}

async function job(mode: string) {
  const scratch = await fs.mkdtemp(path.join(temp, 'job-'))
  const model = path.join(scratch, 'model.stl')
  await fs.writeFile(model, mode)
  return { scratch, model, seen: async () => JSON.parse(await fs.readFile(path.join(scratch, 'seen.json'), 'utf8')) as Record<string, any> }
}

const profiles = { machine: { name: 'm' }, process: { name: 'p' }, filament: { name: 'f' } }
const limits = { timeoutMs: 60_000, memoryBytes: 2 ** 30 }

describe('runEngine', () => {
  it('slices plate 1 in the scratch folder with the profiles, without the worker’s environment, and reads its estimate', async () => {
    vi.stubEnv('STLQUEST_TOKEN', 'stlq_slicer_secret')
    const { scratch, model, seen } = await job('ok')
    const runner: EngineRunner = { command: await fakeEngine(), limits, residentBytes: async () => 0 }
    expect(await runEngine(runner, scratch, model, profiles)).toEqual({ seconds: 2430, grams: 24.89, engineVersion: '2.5.4' })
    const run = await seen()
    expect(run.args).toEqual([
      '--load-settings',
      `${scratch}/machine.json;${scratch}/process.json`,
      '--load-filaments',
      `${scratch}/filament.json`,
      '--slice',
      '1',
      '--export-3mf',
      'estimate.3mf',
      '--outputdir',
      `${scratch}/out`,
      model,
    ])
    expect(run.profiles).toEqual([profiles.machine, profiles.process, profiles.filament])
    expect(await fs.realpath(run.cwd)).toBe(await fs.realpath(scratch))
    expect(
      Object.keys(run.env)
        .filter((key) => !key.startsWith('__CF') && key !== 'PWD' && key !== 'SHLVL' && key !== '_')
        .sort(),
    ).toEqual(['HOME', 'LC_ALL', 'PATH', 'TMPDIR'])
    expect(run.env.HOME).toBe(`${scratch}/home`)
  })

  it('reports the engine’s own reason for a refused model, without the scratch path or the display warning', async () => {
    const { scratch, model } = await job('outside')
    expect(await failure(runEngine({ command: await fakeEngine(), limits }, scratch, model, profiles))).toEqual({
      code: 'unsupported_model',
      detail: 'No object fits /model.stl',
    })
  })

  it('reports a crash with its last output line, and a project with no slice information', async () => {
    const crash = await job('crash')
    const command = await fakeEngine()
    expect(await failure(runEngine({ command, limits }, crash.scratch, crash.model, profiles))).toEqual({
      code: 'engine_error',
      detail: 'segfault in slicing',
    })
    const empty = await job('no-project')
    expect(await failure(runEngine({ command, limits }, empty.scratch, empty.model, profiles))).toEqual({
      code: 'engine_error',
      detail: 'the engine wrote no sliced project',
    })
  })

  it('kills the engine’s whole process group at the deadline and reports a timeout', async () => {
    const { scratch, model } = await job('hang')
    const deadline = new AbortController()
    let group: number | undefined
    const pending = runEngine(
      {
        command: await fakeEngine(),
        limits: { ...limits, timeoutMs: 120_000 },
        deadline: deadline.signal,
        // The first reading means the engine runs; the deadline passes then.
        residentBytes: async (processGroup) => {
          group = processGroup
          deadline.abort()
          return 0
        },
      },
      scratch,
      model,
      profiles,
    )
    expect(await failure(pending)).toEqual({ code: 'timeout', detail: 'the engine ran past 120 s' })
    expect(() => process.kill(-group!, 0)).toThrow()
  })

  it('kills the engine when its memory passes the cap, and takes a kill from elsewhere for the container’s memory limit', async () => {
    const command = await fakeEngine()
    const hang = await job('hang')
    expect(
      await failure(
        runEngine(
          { command, limits: { ...limits, memoryBytes: 2 ** 20 }, residentBytes: async () => 2 ** 21 },
          hang.scratch,
          hang.model,
          profiles,
        ),
      ),
    ).toEqual({ code: 'out_of_memory', detail: 'the engine used more than 1 MiB' })
    const killed = await job('killed')
    expect((await failure(runEngine({ command, limits }, killed.scratch, killed.model, profiles))).code).toBe('out_of_memory')
  })
})

describe.runIf(process.platform === 'linux')('residentBytes', () => {
  it('adds up the resident memory of a process group from /proc', async () => {
    const child = spawn(process.execPath, ['-e', "process.stdout.write('up'); setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    await new Promise((resolve) => child.stdout.once('data', resolve))
    try {
      expect(await residentBytes(child.pid!)).toBeGreaterThan(2 ** 20)
      expect(await residentBytes(2 ** 22 + 1)).toBe(0)
    } finally {
      process.kill(-child.pid!, 'SIGKILL')
    }
  })
})
