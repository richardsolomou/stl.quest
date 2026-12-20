import { describe, expect, it, vi } from 'vitest'
import { MAX_STEP_TRIANGLES } from '../../core/mesh/step'
import { MeshTooLargeError } from '../../core/mesh/stl'
import { tessellateStep } from './step'

// A tessellation one triangle over the cap, without building one: the cap counts the index entries before it reads them.
vi.mock('occt-import-js', () => ({
  default: async () => ({
    HEAP8: new Int8Array(0),
    ReadStepFile: () => ({
      success: true,
      meshes: [{ attributes: { position: { array: [] } }, index: { array: { length: (5_000_000 + 1) * 3 } } }],
    }),
  }),
}))

describe('tessellateStep', () => {
  it('reports a STEP model over the triangle cap as too large, not as a file it could not read', async () => {
    const tessellated = tessellateStep(new Uint8Array([1]))

    await expect(tessellated).rejects.toBeInstanceOf(MeshTooLargeError)
    await expect(tessellated).rejects.toThrow(`the limit is ${MAX_STEP_TRIANGLES}`)
  })
})
