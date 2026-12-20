import { expect, it } from 'vitest'
import { MAX_STEP_TRIANGLES } from './mesh/step'
import {
  ASSET_GENERATION_MEMORY_MULTIPLIER,
  assetGenerationCoverage,
  assetGenerationReservation,
  TESSELLATION_HEAP_BYTES,
  TESSELLATION_MESH_HEAP_MB,
} from './uploadLimits'

const MB = 1024 * 1024

it('reserves for a CAD model what a conversion can hold: the tessellator’s heap, its worker’s heap, the triangle list, and the STL', () => {
  // The worker's heap holds the mesh arrays the tessellator returns; the triangle list and binary STL at the limit and the
  // file sit beside it.
  const stl = 84 + MAX_STEP_TRIANGLES * 50
  const bound = (bytes: number) => TESSELLATION_HEAP_BYTES + TESSELLATION_MESH_HEAP_MB * MB + MAX_STEP_TRIANGLES * 9 * 4 + stl + bytes
  for (const name of ['models/a__part.step', 'models/a__part.STP']) {
    for (const bytes of [1000, 32 * MB, 48 * MB, 64 * MB]) {
      expect(assetGenerationReservation(name, bytes), `${name} at ${bytes} bytes`).toBeGreaterThanOrEqual(bound(bytes))
    }
  }
  // A mesh has no such ceiling: its parse grows with the file.
  expect(assetGenerationReservation('models/a__part.stl', 1000)).toBe(1000 * ASSET_GENERATION_MEMORY_MULTIPLIER)
  expect(assetGenerationReservation('models/a__part.stl', 64 * MB)).toBe(64 * MB * ASSET_GENERATION_MEMORY_MULTIPLIER)
})

it('reserves the bound for a STEP model whatever its size, plus the file, since a small file can describe a huge part', () => {
  const small = assetGenerationReservation('models/a__part.step', 1000)
  expect(assetGenerationReservation('models/a__part.step', 64 * MB)).toBe(small - 1000 + 64 * MB)
})

it('covers with a model’s reservation every byte the reservation was made for, and no more', () => {
  for (const name of ['part.stl', 'part.3mf', 'part.step', 'part.stp']) {
    for (const bytes of [1, 1000, 20 * MB, 32 * MB, 39 * MB, 40 * MB, 41 * MB, 48 * MB, 64 * MB, 256 * MB]) {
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
