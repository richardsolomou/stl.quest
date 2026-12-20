import { expect, it } from 'vitest'
import { MAX_STEP_TRIANGLES, stepPositions } from './step'
import { MeshTooLargeError } from './stl'

function tessellated(triangles: number) {
  return {
    success: true,
    meshes: [
      {
        attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } },
        index: { array: { length: triangles * 3 } as ArrayLike<number> },
      },
    ],
  }
}

it('joins the bodies of a tessellated STEP file into one triangle list', () => {
  const body = { attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } }, index: { array: [0, 1, 2] } }
  expect(Array.from(stepPositions({ success: true, meshes: [body, body] }))).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0])
})

it('refuses a STEP model that tessellates into more triangles than memory allows, as too large rather than unreadable', () => {
  // The count follows the part's size, not the file's, so it is checked before any copy of the mesh is made.
  expect(() => stepPositions(tessellated(MAX_STEP_TRIANGLES + 1))).toThrow(MeshTooLargeError)
  expect(() => stepPositions(tessellated(MAX_STEP_TRIANGLES + 1))).toThrow(/limit is 5000000/)
})
