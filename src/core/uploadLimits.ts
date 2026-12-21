import { isTessellatedFormat, modelFormat } from './assetKeys'
import type { MeshDemand } from './mesh/demand'
import { MAX_STEP_TRIANGLES } from './mesh/step'
import { BINARY_STL_HEADER_BYTES, BINARY_STL_TRIANGLE_BYTES, maxBinaryStlTriangles } from './mesh/stl'

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
/**
 * A mesh's reservation per byte. A binary STL takes 50 bytes a triangle, and its pass holds the file, a 36-byte
 * triangle, and its preview's simplification (see `PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE`). A 3MF or OBJ can hold
 * more triangles a byte, so its pass learns what it holds from its parse and reserves again (see `meshPassBytes`).
 */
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
 * What a model's preview holds per triangle of its mesh while it is simplified: its welded indices, a vertex's position
 * for up to one vertex a triangle, and the simplifier's WebAssembly heap, which welding first grows to about 75 bytes a
 * triangle and simplifying reuses. Measured at 99 on a 5 million triangle mesh of one vertex a triangle, the most a
 * mesh welds to before it is simplified in parts instead (see `simplifierMesh` in the asset pipeline).
 */
export const PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE = 100

/**
 * What encoding a preview at its triangle cap holds besides the mesh, measured at about 120 MiB of resident memory for
 * one whose triangles share no corners, the most vertices a simplified mesh keeps.
 */
export const PREVIEW_ENCODING_BYTES = 160 * 1024 * 1024

/** A mesh gets a preview when its file is over this size, or when it has more than `PREVIEW_MIN_TRIANGLES`. */
export const PREVIEW_MIN_BYTES = 12 * 1024 * 1024
export const PREVIEW_MIN_TRIANGLES = 400_000

/** Whether a mesh's pass builds it a preview, by its file's size and its triangles. */
export function meshGetsPreview(fileBytes: number, triangles: number) {
  return fileBytes > PREVIEW_MIN_BYTES || triangles > PREVIEW_MIN_TRIANGLES
}

/**
 * What a mesh file's pass holds at its peak, once its parse has told what it holds (see `MeshDemand`): the parse's own
 * peak, or the file and its 36-byte triangles with the most one later step adds, whichever is more. A thumbnail
 * projects a copy of the triangles straight after the parse, before the parse's garbage is collected, so the copy adds
 * to the parse's peak too. It is free again before a preview's simplification and encoding. A pass learns its
 * triangles only from its content, which may hold many more a byte than its format's reservation covers, or be another
 * format than its name says.
 */
export function meshPassBytes(fileBytes: number, demand: MeshDemand, { thumbnail, preview }: { thumbnail: boolean; preview: boolean }) {
  const triangles = demand.triangles * 36
  const previewing = preview && meshGetsPreview(fileBytes, demand.triangles)
  const simplification = previewing ? demand.triangles * PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE + PREVIEW_ENCODING_BYTES : 0
  const thumbnailCopy = thumbnail ? triangles : 0
  return Math.max(demand.bytes + thumbnailCopy, fileBytes + triangles + Math.max(thumbnailCopy, simplification))
}

/**
 * What a plate's indexed mesh holds while it is built from a model's triangles: per triangle, its index list and the copy
 * it is trimmed to; per vertex, its position table doubled as it grows, the position copy it is trimmed to, and its hash
 * table, which grows to twice and up to four times the vertices. Measured at 142 bytes a triangle on a mesh of one vertex
 * a corner, the most it can weld to, and 44 on a closed surface of half a vertex a triangle.
 */
const PLATE_MESH_BYTES_PER_TRIANGLE = 24
const PLATE_MESH_BYTES_PER_VERTEX = 52

/**
 * What a plate build of a mesh file holds at its peak once it holds `vertices` of its plate mesh: a pass that makes no
 * thumbnail or preview (see `meshPassBytes`), and the plate mesh on top, since it is built straight after the parse.
 * Its XML is written a few thousand entries at a time, which the warning slack covers.
 */
export function platePassBytes(fileBytes: number, demand: MeshDemand, vertices: number) {
  const parse = meshPassBytes(fileBytes, demand, { thumbnail: false, preview: false })
  return parse + demand.triangles * PLATE_MESH_BYTES_PER_TRIANGLE + vertices * PLATE_MESH_BYTES_PER_VERTEX
}

/** The most vertices a plate mesh of this many triangles welds to: one a corner. */
export function plateMeshMaxVertices(triangles: number) {
  return triangles * 3
}

/**
 * How much of the generation memory budget a plate build reserves before it reads its model. A binary STL's size bounds
 * its triangles, so an STL reserves the most its plate mesh can weld to; a text STL packed denser than that is refused
 * once it parses and read again. A 3MF or OBJ reserves what a measurement does, and its parse tells what it holds (see
 * `platePassBytes`).
 */
export function plateBuildReservation(filePath: string, bytes: number) {
  if (modelFormat(filePath) !== 'stl') return assetGenerationReservation(filePath, bytes, false)
  const triangles = maxBinaryStlTriangles(bytes)
  return platePassBytes(bytes, { triangles, bytes: 0 }, plateMeshMaxVertices(triangles))
}

/**
 * Whether a mesh file may get a preview, before it is read: one over the size, or one of a format dense enough to hold
 * more triangles than that in less. An STL takes at least 50 bytes a triangle, too many to.
 */
function meshMayPreview(filePath: string, bytes: number) {
  return bytes > PREVIEW_MIN_BYTES || modelFormat(filePath) !== 'stl'
}

/**
 * What a STEP conversion can hold besides its file: the tessellator's heap, its worker's heap with the mesh arrays, and
 * the triangle list and STL built from them, whose sizes the triangle limit bounds before they are allocated.
 */
const TESSELLATION_BOUND_BYTES =
  TESSELLATION_HEAP_BYTES +
  TESSELLATION_MESH_HEAP_MB * 1024 * 1024 +
  MAX_STEP_TRIANGLES * 9 * 4 +
  BINARY_STL_HEADER_BYTES +
  MAX_STEP_TRIANGLES * BINARY_STL_TRIANGLE_BYTES

/** What a STEP model's preview holds beside its conversion: its mesh simplified at the triangle limit, and encoded. */
const TESSELLATION_PREVIEW_BYTES = MAX_STEP_TRIANGLES * PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE + PREVIEW_ENCODING_BYTES

/** How many bytes of the generation memory budget may hold a model of this format, which sets its size limit. */
export function assetGenerationMemoryMultiplier(filePath: string) {
  return isTessellatedFormat(modelFormat(filePath)) ? TESSELLATION_MEMORY_MULTIPLIER : ASSET_GENERATION_MEMORY_MULTIPLIER
}

/**
 * How much of the generation memory budget a model's asset pass reserves before it is read. A mesh reserves its size
 * times its format's multiplier, since its parse and its preview's simplification grow with the file, and the preview's
 * encoding at its cap. A mesh whose parse tells it holds more reserves again (see `meshPassBytes`). A CAD model's mesh
 * grows with the part rather than the file, so it reserves the bound on what a conversion and its preview can hold, plus
 * the file. A pass that makes no preview, such as a measurement, reserves none of it.
 */
export function assetGenerationReservation(filePath: string, bytes: number, preview = true) {
  if (isTessellatedFormat(modelFormat(filePath))) return TESSELLATION_BOUND_BYTES + (preview ? TESSELLATION_PREVIEW_BYTES : 0) + bytes
  const encoding = preview && meshMayPreview(filePath, bytes) ? PREVIEW_ENCODING_BYTES : 0
  return bytes * ASSET_GENERATION_MEMORY_MULTIPLIER + encoding
}

/**
 * The largest model of this file's format that a reservation of `held` bytes covers with its preview, the inverse of
 * the one above.
 */
export function assetGenerationCoverage(filePath: string, held: number) {
  if (isTessellatedFormat(modelFormat(filePath))) return Math.max(0, held - TESSELLATION_BOUND_BYTES - TESSELLATION_PREVIEW_BYTES)
  const withoutPreview = Math.floor(held / ASSET_GENERATION_MEMORY_MULTIPLIER)
  if (!meshMayPreview(filePath, withoutPreview)) return withoutPreview
  const withPreview = Math.max(0, Math.floor((held - PREVIEW_ENCODING_BYTES) / ASSET_GENERATION_MEMORY_MULTIPLIER))
  // An STL just over the size takes a preview its reservation may not hold, so the most this covers is the size.
  return meshMayPreview(filePath, withPreview) ? withPreview : PREVIEW_MIN_BYTES
}
