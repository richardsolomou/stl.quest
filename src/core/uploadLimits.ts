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

/** How many bytes of the generation memory budget each byte of a model reserves while its assets are generated. */
export function assetGenerationMemoryMultiplier(filePath: string) {
  return isTessellatedFormat(modelFormat(filePath)) ? TESSELLATION_MEMORY_MULTIPLIER : ASSET_GENERATION_MEMORY_MULTIPLIER
}

/**
 * How much of the generation memory budget a model's asset pass reserves: its size times its format's multiplier, and
 * for a CAD model at least the tessellator's whole heap, since its mesh grows with the part rather than the file.
 */
export function assetGenerationReservation(filePath: string, bytes: number) {
  const scaled = bytes * assetGenerationMemoryMultiplier(filePath)
  return isTessellatedFormat(modelFormat(filePath)) ? Math.max(scaled, TESSELLATION_HEAP_BYTES) : scaled
}
