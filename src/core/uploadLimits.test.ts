import { expect, it } from 'vitest'
import { MAX_STEP_TRIANGLES } from './mesh/step'
import {
  ASSET_GENERATION_MEMORY_BUDGET,
  ASSET_GENERATION_MEMORY_MULTIPLIER,
  assetGenerationCoverage,
  assetGenerationReservation,
  meshPassBytes,
  plateBuildReservation,
  plateMeshMaxVertices,
  platePassBytes,
  PREVIEW_ENCODING_BYTES,
  PREVIEW_MIN_BYTES,
  PREVIEW_MIN_TRIANGLES,
  PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE,
  TESSELLATION_HEAP_BYTES,
  TESSELLATION_MEMORY_MULTIPLIER,
  TESSELLATION_MESH_HEAP_MB,
} from './uploadLimits'

const MB = 1024 * 1024

it('reserves for a CAD model what a conversion and its preview can hold: both heaps, the triangle list, the STL, and the preview', () => {
  // The worker's heap holds the mesh arrays the tessellator returns; the triangle list and binary STL at the limit, the
  // preview simplified and encoded from them, and the file sit beside it.
  const stl = 84 + MAX_STEP_TRIANGLES * 50
  const conversion = (bytes: number) => TESSELLATION_HEAP_BYTES + TESSELLATION_MESH_HEAP_MB * MB + MAX_STEP_TRIANGLES * 9 * 4 + stl + bytes
  const preview = MAX_STEP_TRIANGLES * PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE + PREVIEW_ENCODING_BYTES
  for (const name of ['models/a__part.step', 'models/a__part.STP']) {
    for (const bytes of [1000, 32 * MB, 48 * MB, 64 * MB]) {
      expect(assetGenerationReservation(name, bytes), `${name} at ${bytes} bytes`).toBeGreaterThanOrEqual(conversion(bytes) + preview)
      expect(assetGenerationReservation(name, bytes, false), `${name} at ${bytes} bytes`).toBe(conversion(bytes))
    }
  }
  // A mesh has no such ceiling: its parse grows with the file, and only the preview's encoding is fixed.
  expect(assetGenerationReservation('models/a__part.stl', 64 * MB)).toBe(
    64 * MB * ASSET_GENERATION_MEMORY_MULTIPLIER + PREVIEW_ENCODING_BYTES,
  )
  expect(assetGenerationReservation('models/a__part.stl', 64 * MB, false)).toBe(64 * MB * ASSET_GENERATION_MEMORY_MULTIPLIER)
})

it('reserves a preview’s encoding only for a mesh that may get one', () => {
  // An STL under the size cannot hold the triangles that would give it a preview; a denser format can.
  expect(Math.floor(PREVIEW_MIN_BYTES / 50)).toBeLessThanOrEqual(PREVIEW_MIN_TRIANGLES)
  expect(assetGenerationReservation('part.stl', PREVIEW_MIN_BYTES)).toBe(PREVIEW_MIN_BYTES * ASSET_GENERATION_MEMORY_MULTIPLIER)
  expect(assetGenerationReservation('part.stl', PREVIEW_MIN_BYTES + 1)).toBe(
    (PREVIEW_MIN_BYTES + 1) * ASSET_GENERATION_MEMORY_MULTIPLIER + PREVIEW_ENCODING_BYTES,
  )
  expect(['part.3mf', 'part.obj'].map((name) => assetGenerationReservation(name, 1000))).toEqual([
    1000 * ASSET_GENERATION_MEMORY_MULTIPLIER + PREVIEW_ENCODING_BYTES,
    1000 * ASSET_GENERATION_MEMORY_MULTIPLIER + PREVIEW_ENCODING_BYTES,
  ])
})

it('holds for a mesh pass what its parse said, or its triangle list and its thumbnail or preview, whichever is more', () => {
  const triangles = PREVIEW_MIN_TRIANGLES + 1
  const listed = MB + triangles * 36
  const previewed = listed + triangles * PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE + PREVIEW_ENCODING_BYTES
  const both = { thumbnail: true, preview: true }
  expect(meshPassBytes(MB, { triangles, bytes: 0 }, both)).toBe(previewed)
  expect(meshPassBytes(MB, { triangles, bytes: 0 }, { thumbnail: false, preview: false })).toBe(listed)
  // A thumbnail's copy of the triangles is free again before the preview, so it counts only without one.
  expect(meshPassBytes(MB, { triangles, bytes: 0 }, { thumbnail: true, preview: false })).toBe(listed + triangles * 36)
  expect(meshPassBytes(MB, { triangles, bytes: previewed + 1 }, both)).toBe(previewed + 1 + triangles * 36)
  expect(meshPassBytes(MB, { triangles, bytes: previewed + 1 }, { thumbnail: false, preview: true })).toBe(previewed + 1)
  // A small mesh of few triangles gets no preview, so it holds none of one, as `generateVisualAssets` decides.
  expect(meshPassBytes(MB, { triangles: PREVIEW_MIN_TRIANGLES, bytes: 0 }, both)).toBe(MB + PREVIEW_MIN_TRIANGLES * 72)
  expect(meshPassBytes(PREVIEW_MIN_BYTES + 1, { triangles: 1, bytes: 0 }, both)).toBe(
    PREVIEW_MIN_BYTES + 1 + 36 + PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE + PREVIEW_ENCODING_BYTES,
  )
})

it('reserves for a binary STL its file, its triangle list, and its preview’s simplification', () => {
  // A binary STL's 84-byte header and 50 bytes a triangle, with and without a preview.
  for (const triangles of [1000, 500_000, 5_000_000]) {
    const bytes = 84 + triangles * 50
    const holds = bytes + triangles * 9 * 4 + triangles * PREVIEW_SIMPLIFICATION_BYTES_PER_TRIANGLE
    expect(assetGenerationReservation('part.stl', bytes), `${triangles} triangles`).toBeGreaterThanOrEqual(holds)
  }
})

it('fits a STEP model at the size limit and its preview within the default budget', () => {
  expect(assetGenerationReservation('part.step', ASSET_GENERATION_MEMORY_BUDGET / TESSELLATION_MEMORY_MULTIPLIER)).toBeLessThanOrEqual(
    ASSET_GENERATION_MEMORY_BUDGET,
  )
})

it('reserves the bound for a STEP model whatever its size, plus the file, since a small file can describe a huge part', () => {
  const small = assetGenerationReservation('models/a__part.step', 1000)
  expect(assetGenerationReservation('models/a__part.step', 64 * MB)).toBe(small - 1000 + 64 * MB)
})

it('covers with a model’s reservation every byte the reservation was made for, and no more', () => {
  for (const name of ['part.stl', 'part.3mf', 'part.step', 'part.stp']) {
    for (const bytes of [1, 1000, 12 * MB, 12 * MB + 1, 20 * MB, 32 * MB, 39 * MB, 40 * MB, 41 * MB, 48 * MB, 64 * MB, 256 * MB]) {
      const reservation = assetGenerationReservation(name, bytes)
      expect(assetGenerationCoverage(name, reservation), `${name} at ${bytes} bytes`).toBeGreaterThanOrEqual(bytes)
      expect(assetGenerationReservation(name, assetGenerationCoverage(name, reservation)), `${name} at ${bytes} bytes`).toBeLessThanOrEqual(
        reservation,
      )
    }
  }
  // Less than a CAD model's bound covers none of it.
  expect(assetGenerationCoverage('part.step', 64 * MB)).toBe(0)
})

it('reserves for a plate build of an STL the most its triangles can weld to, and for a 3MF or OBJ what a measurement does', () => {
  // A binary STL's 84-byte header and 50 bytes a triangle bound its triangles.
  for (const triangles of [1000, 500_000, 5_000_000]) {
    const bytes = 84 + triangles * 50
    expect(plateBuildReservation('todo/part.stl', bytes)).toBe(
      platePassBytes(bytes, { triangles, bytes: 0 }, plateMeshMaxVertices(triangles)),
    )
  }
  for (const name of ['todo/part.3mf', 'todo/part.obj'])
    expect(plateBuildReservation(name, 10 * MB)).toBe(assetGenerationReservation(name, 10 * MB, false))
})
