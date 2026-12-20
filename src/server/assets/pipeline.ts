import { isMainThread } from 'node:worker_threads'
import { MeshoptSimplifier } from 'meshoptimizer'
import { type MeshDemandCheck, MeshDemandRefused } from '../../core/mesh/demand'
import { decodePreviewMesh, encodePreviewMesh, MAX_PREVIEW_TRIANGLES } from '../../core/mesh/previewMesh'
import { parseModelPositions } from '../../core/mesh/model'
import { rasterize } from '../../core/mesh/rasterize'
import { exportBinaryStl } from '../../core/mesh/stl'
import { encodePng } from './png'
import { heldBytes, liveBytes, sampleTessellationPeak, type TessellationMemory, tessellateStep } from './step'
import type { ModelDimensions } from '../../core/types'
import { meshGetsPreview, meshPassBytes } from '../../core/uploadLimits'

const THUMB_SIZE = 256
const PREVIEW_MAX_BYTES = 5_000_000
const PREVIEW_MAX_FRACTION = 0.45
const PREVIEW_MAX_ERROR = 0.02
const PREVIEW_TARGET_FILL = 0.9

export type GeneratedAssets = {
  previewStl?: Uint8Array
  /** The STL a STEP file is tessellated into, which stands in for it wherever a mesh is needed. */
  meshStl?: Uint8Array
  modelDimensions: ModelDimensions
  modelVolumeMm3?: number
  modelSurfaceAreaMm2?: number
  /** What a STEP file's conversion held, for the queue to log against its reservation. */
  tessellation?: TessellationMemory
  /** What a mesh file's pass held, for the queue to log against its reservation. */
  meshMemory?: MeshMemory
}

/**
 * The most a mesh file's pass was seen holding over what its worker held live before it, its file included, sampled
 * after each large allocation as a STEP conversion's peak is. Unknown when the pass ran on the main thread.
 */
export type MeshMemory = { triangles: number; peakBytes?: number }

/** What a pass's thread was seen holding at most, before its base comes off. */
type PassPeak = { triangles: number; peakBytes: number }

/**
 * What one visual-asset pass makes. `tessellate` comes from the file's extension, the same rule every reader of the
 * mesh uses, so a file is converted exactly when its STL is what the viewer, slicer links, and plates will read.
 */
export type VisualAssetWants = { thumbnail: boolean; preview: boolean; tessellate: boolean }

/** What a mesh pass reserved of the asset memory budget, and the whole budget. */
export type MeshBudget = { reserved: number; limit: number }

/**
 * Makes a model's visual assets. A mesh pass that would hold more than it reserved of the memory budget stops with
 * `MeshDemandRefused` before it does, as soon as its parse tells what it holds, and before its thumbnail.
 */
export async function generateVisualAssets(
  file: Uint8Array,
  wants: VisualAssetWants,
  thumbnailReady?: (thumbnail: Uint8Array) => void | Promise<void>,
  budget?: MeshBudget,
): Promise<GeneratedAssets> {
  const step = wants.tessellate
  // What a mesh pass's worker held live before it, so its peak counts only what the pass holds, its file included. On the
  // main thread a pass shares the heap with requests and other passes, so no reading is its own, and a collection
  // there would stall every request: its peak is unknown.
  const live = step || isMainThread ? undefined : liveBytes()
  const { positions, memory } = step ? await tessellateStep(file) : await meshPositions(file, wants, budget)
  if (wants.thumbnail) {
    const thumbnail = encodePng(rasterize(positions, THUMB_SIZE), THUMB_SIZE, THUMB_SIZE)
    await thumbnailReady?.(thumbnail)
  }
  const geometry = meshGeometry(positions)
  // Browsers and slicers cannot read STEP, so its tessellation is kept whole as the STL they open instead.
  const meshStl = step ? exportBinaryStl(positions) : undefined
  const sample = () => sampleTessellationPeak(memory)
  sample()
  const previewStl = wants.preview ? await buildPreview(positions, meshStl?.byteLength ?? file.byteLength, sample) : undefined
  return {
    meshStl,
    previewStl,
    modelDimensions: geometry.dimensions,
    modelVolumeMm3: geometry.volumeMm3,
    modelSurfaceAreaMm2: geometry.surfaceAreaMm2,
    ...(step
      ? { tessellation: memory as TessellationMemory }
      : {
          meshMemory: {
            triangles: memory.triangles,
            peakBytes: live === undefined ? undefined : memory.peakBytes - live + file.byteLength,
          },
        }),
  }
}

async function meshPositions(
  file: Uint8Array,
  { thumbnail, preview }: VisualAssetWants,
  budget: MeshBudget | undefined,
): Promise<{ positions: Float32Array; memory: PassPeak }> {
  let peakBytes = 0
  const check: MeshDemandCheck = (demand) => {
    // A demand comes after each step of a parse that may hold the most, such as a 3MF's XML, so it samples the peak too.
    peakBytes = Math.max(peakBytes, heldBytes())
    if (!budget) return
    // A guess asks for no more than the whole budget, so only what the parse surely holds fails it as too large.
    const needs = (withPreview: boolean) => {
      const wants = { thumbnail, preview: withPreview }
      const sure = meshPassBytes(file.byteLength, demand, wants)
      if (demand.likely === undefined) return sure
      return Math.max(sure, Math.min(budget.limit, meshPassBytes(file.byteLength, { ...demand, bytes: demand.likely }, wants)))
    }
    const bytes = needs(preview)
    if (bytes > budget.reserved) throw new MeshDemandRefused(bytes, demand.triangles, needs(false))
  }
  const positions = await parseMesh(file, check)
  const triangles = positions.length / 9
  // A format whose parse tells nothing, such as an STL, learns what its preview holds here.
  check({ triangles, bytes: 0 })
  return { positions, memory: { triangles, peakBytes } }
}

function meshGeometry(positions: Float32Array): { dimensions: ModelDimensions; volumeMm3?: number; surfaceAreaMm2?: number } {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  let signedVolumeSix = 0
  let surfaceAreaMm2 = 0
  for (let index = 0; index < positions.length; index += 9) {
    const ax = positions[index]
    const ay = positions[index + 1]
    const az = positions[index + 2]
    const bx = positions[index + 3]
    const by = positions[index + 4]
    const bz = positions[index + 5]
    const cx = positions[index + 6]
    const cy = positions[index + 7]
    const cz = positions[index + 8]
    signedVolumeSix += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    const abx = bx - ax
    const aby = by - ay
    const abz = bz - az
    const acx = cx - ax
    const acy = cy - ay
    const acz = cz - az
    const crossX = aby * acz - abz * acy
    const crossY = abz * acx - abx * acz
    const crossZ = abx * acy - aby * acx
    surfaceAreaMm2 += Math.hypot(crossX, crossY, crossZ) / 2
  }
  for (let index = 0; index < positions.length; index++) {
    const axis = index % 3
    bounds[axis] = Math.min(bounds[axis], positions[index])
    bounds[axis + 3] = Math.max(bounds[axis + 3], positions[index])
  }
  const volumeMm3 = Math.abs(signedVolumeSix) / 6
  return {
    dimensions: {
      widthMm: bounds[3] - bounds[0],
      depthMm: bounds[4] - bounds[1],
      heightMm: bounds[5] - bounds[2],
    },
    volumeMm3: volumeMm3 > Number.EPSILON ? volumeMm3 : undefined,
    surfaceAreaMm2: surfaceAreaMm2 > Number.EPSILON ? surfaceAreaMm2 : undefined,
  }
}

/** The preview mesh, sampling the pass's peak after each step that allocates in proportion to the mesh. */
async function buildPreview(positions: Float32Array, originalBytes: number, sample: () => void): Promise<Uint8Array | undefined> {
  const triangleCount = positions.length / 9
  if (!meshGetsPreview(originalBytes, triangleCount)) return undefined

  const byteCap = Math.min(PREVIEW_MAX_BYTES, originalBytes * PREVIEW_MAX_FRACTION)
  await MeshoptSimplifier.ready
  const mesh = simplifierMesh(positions)
  sample()
  const maxTriangles = Math.min(triangleCount, MAX_PREVIEW_TRIANGLES)
  let targetTriangles = maxTriangles
  let best: Uint8Array | undefined
  for (let attempt = 0; attempt < 4; attempt++) {
    const previewIndices = targetTriangles < triangleCount ? simplified(mesh, targetTriangles) : mesh.indices
    // The simplifier's WebAssembly heap keeps its largest size, so its peak still shows once it returns.
    sample()
    if (!previewIndices.length || previewIndices.length > MAX_PREVIEW_TRIANGLES * 3) return best
    const preview = await encodePreviewMesh(mesh.positions, previewIndices)
    sample()
    if (preview.byteLength <= byteCap) {
      best = preview
      if (targetTriangles === triangleCount || preview.byteLength >= byteCap * PREVIEW_TARGET_FILL) return preview
    }
    const adjusted = Math.min(maxTriangles, Math.floor(targetTriangles * (byteCap / preview.byteLength) * PREVIEW_TARGET_FILL))
    if (adjusted === targetTriangles || adjusted <= 0) return best
    targetTriangles = adjusted
  }
  return best
}

/**
 * The mesh the simplifier sees. Its memory follows the vertices: about 33 bytes a triangle and 40 a vertex, and every
 * vertex its own heap only grows to hold. A triangle list repeats each vertex at every corner, three a triangle, so
 * corners at one position are welded first: a closed surface has about half a vertex a triangle, and strips such as
 * cylinder walls about one. A mesh with more vertices than triangles after welding is poorly connected, so it is
 * simplified unwelded in parts instead, each a third of it, which holds no more than a welded mesh of one a triangle.
 * Welding runs in the same heap and is freed before simplifying, so the heap grows to the larger of the two alone.
 */
type SimplifierMesh = { positions: Float32Array; indices: Uint32Array; parts: number }

function simplifierMesh(positions: Float32Array): SimplifierMesh {
  const corners = positions.length / 3
  // Each corner's first corner at its position, made the index of its welded vertex below.
  const indices = MeshoptSimplifier.generatePositionRemap(positions, 3)
  let vertexCount = 0
  for (let corner = 0; corner < corners; corner++) if (indices[corner] === corner) vertexCount++
  if (vertexCount > corners / 3) {
    for (let corner = 0; corner < corners; corner++) indices[corner] = corner
    return { positions, indices, parts: SIMPLIFIER_PARTS }
  }
  const welded = new Float32Array(vertexCount * 3)
  let vertex = 0
  // A corner's first corner comes no later than it, so it already holds its welded index when the corner reads it.
  for (let corner = 0; corner < corners; corner++) {
    if (indices[corner] !== corner) {
      indices[corner] = indices[indices[corner]]
      continue
    }
    welded.set(positions.subarray(corner * 3, corner * 3 + 3), vertex * 3)
    indices[corner] = vertex++
  }
  return { positions: welded, indices, parts: 1 }
}

const SIMPLIFIER_PARTS = 3

/** A mesh simplified to about `targetTriangles`, each of its parts to its share, as indices into its positions. */
function simplified({ positions, indices, parts }: SimplifierMesh, targetTriangles: number) {
  if (parts === 1) return MeshoptSimplifier.simplifySloppy(indices, positions, 3, null, targetTriangles * 3, PREVIEW_MAX_ERROR)[0]
  const triangleCount = indices.length / 3
  const partTriangles = Math.ceil(triangleCount / parts)
  const results: Uint32Array[] = []
  for (let first = 0; first < triangleCount; first += partTriangles) {
    const count = Math.min(partTriangles, triangleCount - first)
    const target = Math.max(1, Math.round((targetTriangles * count) / triangleCount))
    // An unwelded part's corners are its own vertices, so it reads its slice of the list with the first indices.
    const local = MeshoptSimplifier.simplifySloppy(
      indices.subarray(0, count * 3),
      positions.subarray(first * 9, (first + count) * 9),
      3,
      null,
      target * 3,
      PREVIEW_MAX_ERROR,
    )[0]
    for (let index = 0; index < local.length; index++) local[index] += first * 3
    results.push(local)
  }
  const joined = new Uint32Array(results.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of results) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}

async function parseMesh(file: Uint8Array, check: MeshDemandCheck): Promise<Float32Array> {
  const preview = await decodePreviewMesh(file, check)
  if (preview) return preview
  return parseModelPositions(file, check)
}
