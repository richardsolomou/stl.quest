import { isTessellatedFormat, modelFormat } from './assetKeys'
import { MAX_STEP_TRIANGLES } from './mesh/step'

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
export const ASSET_GENERATION_MEMORY_MULTIPLIER = 4
export const ASSET_GENERATION_MEMORY_BUDGET = MAX_UPLOAD_BYTES * ASSET_GENERATION_MEMORY_MULTIPLIER
/**
 * A STEP file may take at most 1/64 of the generation memory budget, so a large file of a large part cannot crowd out
 * every other model while it converts. This sets only the size limit; what a conversion reserves is bounded below.
 */
export const TESSELLATION_MEMORY_MULTIPLIER = 64

/** The tessellator's WebAssembly heap grows to at most 2 GiB, which a small file of a large curved part can fill. */
export const TESSELLATION_HEAP_BYTES = 2 * 1024 * 1024 * 1024

/**
 * The JavaScript heap a STEP conversion's worker may grow to. The mesh the tessellator returns lives there as JavaScript
 * arrays, whose size follows the vertices: about 100 bytes a triangle where curved surfaces share them, and 140 where
 * strips such as cylinder walls give each triangle about one, the most a file within the size limit can reach millions
 * of triangles with. This fits the latter at the triangle limit with room to spare. A conversion whose mesh outgrows it
 * stops as too large rather than holding more than it reserved.
 */
export const TESSELLATION_MESH_HEAP_MB = 832

/**
 * What a STEP conversion can hold besides its file: the tessellator's heap, its worker's heap with the mesh arrays, and
 * the triangle list and STL built from them, whose sizes the triangle limit bounds before they are allocated. The
 * preview's simplification is not counted: it costs every format's mesh alike, and none of their reservations hold it.
 */
const TESSELLATION_BOUND_BYTES =
  TESSELLATION_HEAP_BYTES + TESSELLATION_MESH_HEAP_MB * 1024 * 1024 + MAX_STEP_TRIANGLES * 9 * 4 + 84 + MAX_STEP_TRIANGLES * 50

/** How many bytes of the generation memory budget may hold a model of this format, which sets its size limit. */
export function assetGenerationMemoryMultiplier(filePath: string) {
  return isTessellatedFormat(modelFormat(filePath)) ? TESSELLATION_MEMORY_MULTIPLIER : ASSET_GENERATION_MEMORY_MULTIPLIER
}

/**
 * How much of the generation memory budget a model's asset pass reserves. A mesh reserves its size times its format's
 * multiplier, since its parse grows with the file. A CAD model's mesh grows with the part rather than the file, so it
 * reserves the bound on what a conversion can hold, plus the file.
 */
export function assetGenerationReservation(filePath: string, bytes: number) {
  if (!isTessellatedFormat(modelFormat(filePath))) return bytes * ASSET_GENERATION_MEMORY_MULTIPLIER
  return TESSELLATION_BOUND_BYTES + bytes
}

/** The largest model of this file's format that a reservation of `held` bytes covers, the inverse of the one above. */
export function assetGenerationCoverage(filePath: string, held: number) {
  if (!isTessellatedFormat(modelFormat(filePath))) return Math.floor(held / ASSET_GENERATION_MEMORY_MULTIPLIER)
  return Math.max(0, held - TESSELLATION_BOUND_BYTES)
}
