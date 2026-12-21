import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { slicedFileBomb, slicedPlateFile } from '../../../e2e/fixtures/slicedPlate'
import { MAX_STEP_TRIANGLES } from '../../core/mesh/step'
import { ASSET_GENERATION_MEMORY_BUDGET, plateMeshMaxVertices, platePassBytes } from '../../core/uploadLimits'
import { gridStl, looseStl } from '../../../e2e/fixtures/denseMesh'
import { MESH_MEMORY_WARNING_SLACK_BYTES } from './queue'

function gridObj(size: number) {
  const lines: string[] = []
  for (let y = 0; y <= size; y++) for (let x = 0; x <= size; x++) lines.push(`v ${x * 0.1} ${y * 0.1} ${(x * y) % 7}`)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const corner = y * (size + 1) + x + 1
      lines.push(`f ${corner} ${corner + 1} ${corner + size + 2} ${corner + size + 1}`)
    }
  return new TextEncoder().encode(lines.join('\n'))
}

function gridAsciiStl(size: number) {
  const vertex = (x: number, y: number) => `      vertex ${x / 10} ${y / 10} ${(x * y) % 7}\n`
  const facet = (corners: string) => `  facet normal 0 0 1\n    outer loop\n${corners}    endloop\n  endfacet\n`
  const facets: string[] = ['solid grid\n']
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      facets.push(facet(vertex(x, y) + vertex(x + 1, y) + vertex(x + 1, y + 1)))
      facets.push(facet(vertex(x, y) + vertex(x + 1, y + 1) + vertex(x, y + 1)))
    }
  facets.push('endsolid grid\n')
  return new TextEncoder().encode(facets.join(''))
}

const stepJob = { mode: 'visual', wants: { thumbnail: false, preview: false, tessellate: true } }

/** A budget a pass never needs more of: all of it, reserved. */
const unbounded = { reserved: ASSET_GENERATION_MEMORY_BUDGET, limit: ASSET_GENERATION_MEMORY_BUDGET }

function runWorker(
  file: Uint8Array,
  job: Record<string, unknown> = { mode: 'visual', wants: { thumbnail: false, preview: false, tessellate: false } },
  imports: string[] = [],
) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { file, ...job },
      transferList: [file.buffer as ArrayBuffer],
      execArgv: ['--import', 'tsx', ...imports.flatMap((module) => ['--import', module])],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    })
    worker.once('message', resolve)
    worker.once('error', reject)
  })
}

it('generates geometry for a large OBJ within a heap smaller than the file', async () => {
  await expect(runWorker(gridObj(1000))).resolves.toMatchObject({ ok: true, modelDimensions: { widthMm: 100, depthMm: 100, heightMm: 6 } })
}, 60_000)

it('generates geometry for a large ASCII STL within a heap smaller than the file', async () => {
  await expect(runWorker(gridAsciiStl(500))).resolves.toMatchObject({
    ok: true,
    modelDimensions: { widthMm: 50, depthMm: 50, heightMm: 6 },
  })
}, 60_000)

it('measures a mesh pass’s peak in its own worker, counting at least the file it holds throughout', async () => {
  const file = gridObj(400)
  const fileBytes = file.byteLength
  const reply = (await runWorker(file, { mode: 'visual', wants: { thumbnail: false, preview: true, tessellate: false } })) as {
    meshMemory: { triangles: number; peakBytes: number }
  }
  expect(reply).toMatchObject({ ok: true, meshMemory: { triangles: 400 * 400 * 2, peakBytes: expect.any(Number) } })
  expect(reply.meshMemory.peakBytes).toBeGreaterThan(fileBytes)
}, 60_000)

it('stops a mesh pass that would hold more than it reserved, and says what its triangles need', async () => {
  const file = gridObj(400)
  const reply = (await runWorker(file, {
    mode: 'visual',
    wants: { thumbnail: true, preview: false, tessellate: false },
    budget: { reserved: file.byteLength, limit: ASSET_GENERATION_MEMORY_BUDGET },
  })) as { ok: boolean; demand: { bytes: number; triangles: number } }
  expect(reply).toMatchObject({ ok: false, demand: { triangles: 400 * 400 * 2 } })
  expect(reply.demand.bytes).toBeGreaterThan(file.byteLength)
}, 60_000)

it('tessellates a STEP model and leaves a corrupt one as an invalid mesh', async () => {
  const step = new Uint8Array(fs.readFileSync(new URL('../../../e2e/fixtures/step/assembly.step', import.meta.url)))
  const corrupt = step.slice(0, 9_000)
  await expect(runWorker(step, stepJob)).resolves.toMatchObject({
    ok: true,
    modelDimensions: { widthMm: 40, depthMm: 40, heightMm: 15 },
    meshStl: expect.any(Uint8Array),
    // What the conversion held, for the queue to log against its reservation.
    tessellation: {
      triangles: expect.any(Number),
      converterHeapBytes: expect.any(Number),
      jsHeapBytes: expect.any(Number),
      peakBytes: expect.any(Number),
    },
  })
  await expect(runWorker(corrupt, stepJob)).resolves.toMatchObject({ ok: false, invalidMesh: true })
}, 60_000)

it('reports a STEP model over the triangle cap as too large, apart from an unreadable one', async () => {
  // Stands in for the tessellator with one that returns a mesh over the cap, so the worker's own reply is what is tested.
  const hooks = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-occt-'))
  try {
    const kernel = `export default async () => ({ HEAP8: new Int8Array(0), ReadStepFile: () => ({ success: true, meshes: [{ attributes: { position: { array: [] } }, index: { array: { length: ${(MAX_STEP_TRIANGLES + 1) * 3} } } }] }) })`
    await fs.promises.writeFile(path.join(hooks, 'kernel.mjs'), kernel)
    await fs.promises.writeFile(
      path.join(hooks, 'hooks.mjs'),
      `export async function resolve(specifier, context, next) {\n  return specifier === 'occt-import-js' ? { url: new URL('./kernel.mjs', import.meta.url).href, shortCircuit: true } : next(specifier, context)\n}\n`,
    )
    await fs.promises.writeFile(
      path.join(hooks, 'register.mjs'),
      "import { register } from 'node:module'\nregister('./hooks.mjs', import.meta.url)\n",
    )

    await expect(
      runWorker(new TextEncoder().encode('ISO-10303-21;'), stepJob, [pathToFileURL(path.join(hooks, 'register.mjs')).href]),
    ).resolves.toMatchObject({
      ok: false,
      invalidMesh: true,
      meshTooLarge: true,
      message: expect.stringContaining(`the limit is ${MAX_STEP_TRIANGLES}`),
    })
  } finally {
    await fs.promises.rm(hooks, { recursive: true, force: true })
  }
}, 60_000)

it('converts a large OBJ into a plate object within a heap smaller than the file', async () => {
  const xmlPath = path.join(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'plate-worker-')), '3dmodel.model')
  try {
    const job = { mode: 'plate', object: { id: 1, name: 'SQ-1 grid.obj' }, xmlPath, budget: unbounded }
    await expect(runWorker(gridObj(1000), job)).resolves.toEqual({
      ok: true,
      stage: 'complete',
      width: 100,
      depth: 100,
      meshMemory: { triangles: 1000 * 1000 * 2, peakBytes: expect.any(Number) },
    })
  } finally {
    await fs.promises.rm(path.dirname(xmlPath), { recursive: true, force: true })
  }
}, 60_000)

it('reads a sliced file', async () => {
  const file = slicedPlateFile({ objects: [{ id: '1', name: 'Hull.stl', extrusionMm: 100 }] })
  await expect(runWorker(file, { mode: 'sliced' })).resolves.toMatchObject({
    ok: true,
    plates: [{ index: 1, objects: [{ id: '1', name: 'Hull.stl' }] }],
  })
})

it('refuses a sliced file that inflates past its limits within a heap far smaller than it', async () => {
  const bomb = slicedFileBomb([{ name: 'Metadata/plate_1.gcode', text: 'G1 E1\n'.repeat(1 << 18), repeats: 4096, declaredBytes: 1 << 20 }])
  await expect(runWorker(bomb, { mode: 'sliced' })).resolves.toMatchObject({ ok: false, slicedFile: true })
})

it('stops a plate build that would hold more than it reserved before it writes, and measures one that fits in its own worker', async () => {
  const xmlPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stlquest-plate-worker-')), 'plate.model')
  const object = { id: 1, name: 'SQ-1 grid.obj' }
  const refused = gridObj(200)
  await expect(
    runWorker(refused, {
      mode: 'plate',
      object,
      xmlPath,
      budget: { reserved: refused.byteLength, limit: ASSET_GENERATION_MEMORY_BUDGET },
    }),
  ).resolves.toMatchObject({ ok: false, demand: { triangles: 200 * 200 * 2, bytes: expect.any(Number) } })
  expect(fs.existsSync(xmlPath)).toBe(false)

  const file = gridObj(200)
  const fileBytes = file.byteLength
  const reply = (await runWorker(file, {
    mode: 'plate',
    object,
    xmlPath,
    budget: unbounded,
  })) as { meshMemory: { triangles: number; peakBytes: number } }
  expect(reply).toMatchObject({ ok: true, width: 20, depth: 20, meshMemory: { triangles: 200 * 200 * 2, peakBytes: expect.any(Number) } })
  expect(reply.meshMemory.peakBytes).toBeGreaterThan(fileBytes)
  fs.rmSync(path.dirname(xmlPath), { recursive: true })
}, 60_000)

it.each([
  ['triangles that share no corners', () => looseStl(200_000), 200_000],
  ['a closed surface', () => gridStl(300), 300 * 300 * 2],
])(
  'holds a plate build of %s in its own worker inside the warning slack over what its triangles reserve',
  async (_, make, triangles) => {
    const xmlPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stlquest-plate-worker-')), 'plate.model')
    const file = make()
    const need = platePassBytes(file.byteLength, { triangles, bytes: 0 }, plateMeshMaxVertices(triangles))
    const reply = (await runWorker(file, { mode: 'plate', object: { id: 1, name: 'SQ-1 part.stl' }, xmlPath, budget: unbounded })) as {
      meshMemory: { triangles: number; peakBytes: number }
    }
    fs.rmSync(path.dirname(xmlPath), { recursive: true })
    expect(reply.meshMemory.triangles).toBe(triangles)
    // A small pass's peak also counts garbage the worker has not collected yet: the slack the queue's warning allows.
    expect(reply.meshMemory.peakBytes).toBeLessThanOrEqual(need + MESH_MEMORY_WARNING_SLACK_BYTES)
  },
  60_000,
)
