import { expect, it } from 'vitest'
import {
  ASSET_GENERATION_MEMORY_MULTIPLIER,
  assetGenerationReservation,
  TESSELLATION_HEAP_BYTES,
  TESSELLATION_MEMORY_MULTIPLIER,
} from './uploadLimits'

it('reserves at least the tessellator’s whole heap for a CAD model, since a small file can describe a huge part', () => {
  expect(assetGenerationReservation('models/a__part.stl', 1000)).toBe(1000 * ASSET_GENERATION_MEMORY_MULTIPLIER)
  expect(assetGenerationReservation('models/a__part.step', 1000)).toBe(TESSELLATION_HEAP_BYTES)
  expect(assetGenerationReservation('models/a__part.STP', 64 * 1024 * 1024)).toBe(64 * 1024 * 1024 * TESSELLATION_MEMORY_MULTIPLIER)
})
