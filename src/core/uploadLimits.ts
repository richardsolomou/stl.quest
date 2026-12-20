import { isTessellatedFormat, modelFormat } from './assetKeys'

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
export const ASSET_GENERATION_MEMORY_MULTIPLIER = 4
export const ASSET_GENERATION_MEMORY_BUDGET = MAX_UPLOAD_BYTES * ASSET_GENERATION_MEMORY_MULTIPLIER
/**
 * Tessellating a STEP file holds its parsed solids, the kernel's mesh, and the triangle list at once: a 20 MB file peaked
 * at about 50 times its size, so each byte reserves more of the generation memory budget than a mesh file's does.
 */
export const TESSELLATION_MEMORY_MULTIPLIER = 64

/** The tessellator's WebAssembly heap grows to at most 2 GiB, which a small file of a large curved part can fill. */
export const TESSELLATION_HEAP_BYTES = 2 * 1024 * 1024 * 1024

/**
 * What a STEP conversion holds outside the tessellator's heap, per byte of file: the file itself, and the mesh it returns
 * as JavaScript arrays with the triangle list and STL built from them. The arrays took about 240 bytes a triangle and the
 * typed outputs about 100 more, and the densest assembly measured came to 30,000 triangles a megabyte, about 11 bytes of
 * output per byte of file.
 */
export const TESSELLATION_OUTPUT_MULTIPLIER = 12

/** How many bytes of the generation memory budget each byte of a model reserves while its assets are generated. */
export function assetGenerationMemoryMultiplier(filePath: string) {
  return isTessellatedFormat(modelFormat(filePath)) ? TESSELLATION_MEMORY_MULTIPLIER : ASSET_GENERATION_MEMORY_MULTIPLIER
}

/**
 * How much of the generation memory budget a model's asset pass reserves: its size times its format's multiplier. A CAD
 * model reserves at least the tessellator's whole heap, since its mesh grows with the part rather than the file, and at
 * most that heap plus an allowance for its output outside the heap, since the heap cannot grow past its ceiling. The
 * allowance is an estimate from the densest assembly measured, not a bound: a part that tessellates more finely takes
 * more, as a small file of a large curved part can at the floor. A 64 MB STEP file peaked at 867 MiB in the production
 * image, against the 2.75 GiB it reserves.
 */
export function assetGenerationReservation(filePath: string, bytes: number) {
  const scaled = bytes * assetGenerationMemoryMultiplier(filePath)
  if (!isTessellatedFormat(modelFormat(filePath))) return scaled
  return Math.max(TESSELLATION_HEAP_BYTES, Math.min(scaled, TESSELLATION_HEAP_BYTES + bytes * TESSELLATION_OUTPUT_MULTIPLIER))
}

/** The largest model of this file's format that a reservation of `held` bytes covers, the inverse of the one above. */
export function assetGenerationCoverage(filePath: string, held: number) {
  const scaled = Math.floor(held / assetGenerationMemoryMultiplier(filePath))
  if (!isTessellatedFormat(modelFormat(filePath))) return scaled
  return Math.max(scaled, Math.floor((held - TESSELLATION_HEAP_BYTES) / TESSELLATION_OUTPUT_MULTIPLIER))
}
