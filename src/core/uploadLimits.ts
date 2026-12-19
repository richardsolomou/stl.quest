import { isTessellatedFormat, modelFormat } from './assetKeys'

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
export const ASSET_GENERATION_MEMORY_MULTIPLIER = 4
export const ASSET_GENERATION_MEMORY_BUDGET = MAX_UPLOAD_BYTES * ASSET_GENERATION_MEMORY_MULTIPLIER
/**
 * Tessellating a STEP file holds its parsed solids, the kernel's mesh, and the triangle list at once: a 20 MB file peaked
 * at about 50 times its size, so each byte reserves more of the generation memory budget than a mesh file's does.
 */
export const TESSELLATION_MEMORY_MULTIPLIER = 64

/** How many bytes of the generation memory budget each byte of a model reserves while its assets are generated. */
export function assetGenerationMemoryMultiplier(filePath: string) {
  return isTessellatedFormat(modelFormat(filePath)) ? TESSELLATION_MEMORY_MULTIPLIER : ASSET_GENERATION_MEMORY_MULTIPLIER
}
