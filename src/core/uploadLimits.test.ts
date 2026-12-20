import { expect, it } from 'vitest'
import {
  ASSET_GENERATION_MEMORY_MULTIPLIER,
  assetGenerationCoverage,
  assetGenerationReservation,
  TESSELLATION_HEAP_BYTES,
  TESSELLATION_MEMORY_MULTIPLIER,
  TESSELLATION_OUTPUT_MULTIPLIER,
} from './uploadLimits'

const MB = 1024 * 1024

it('reserves at least the tessellator’s whole heap for a CAD model, since a small file can describe a huge part', () => {
  expect(assetGenerationReservation('models/a__part.stl', 1000)).toBe(1000 * ASSET_GENERATION_MEMORY_MULTIPLIER)
  expect(assetGenerationReservation('models/a__part.step', 1000)).toBe(TESSELLATION_HEAP_BYTES)
  expect(assetGenerationReservation('models/a__part.STP', 32 * MB)).toBe(32 * MB * TESSELLATION_MEMORY_MULTIPLIER)
})

it('caps a large CAD model’s reservation at the tessellator’s heap plus its output outside the heap', () => {
  expect(assetGenerationReservation('models/a__part.step', 48 * MB)).toBe(
    TESSELLATION_HEAP_BYTES + 48 * MB * TESSELLATION_OUTPUT_MULTIPLIER,
  )
  expect(assetGenerationReservation('models/a__part.STP', 64 * MB)).toBe(TESSELLATION_HEAP_BYTES + 64 * MB * TESSELLATION_OUTPUT_MULTIPLIER)
  // Below the cap, it reserves what it did before.
  expect(assetGenerationReservation('models/a__part.step', 36 * MB)).toBe(36 * MB * TESSELLATION_MEMORY_MULTIPLIER)
  // A mesh has no such ceiling: its parse grows with the file.
  expect(assetGenerationReservation('models/a__part.stl', 64 * MB)).toBe(64 * MB * ASSET_GENERATION_MEMORY_MULTIPLIER)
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
  // A budget under the tessellator's heap covers a CAD model of its share, as it did before the cap.
  expect(assetGenerationCoverage('part.step', 64 * MB)).toBe(1 * MB)
})
