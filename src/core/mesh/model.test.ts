import { expect, it } from 'vitest'
import { parseModelPositions } from './model'
import { InvalidMeshError } from './stl'

it('refuses to read a STEP file as a mesh', () => {
  const step = new TextEncoder().encode('\uFEFF\nISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n')
  expect(() => parseModelPositions(step)).toThrow(InvalidMeshError)
})

it('refuses a STEP file even when its bytes happen to line up as a binary STL', () => {
  // A binary STL is 84 bytes plus 50 per triangle, with the count at byte 80; this STEP text matches that for one triangle.
  const step = new Uint8Array(134).fill(0x20)
  step.set(new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\n'))
  new DataView(step.buffer).setUint32(80, 1, true)

  expect(() => parseModelPositions(step)).toThrow('STEP files are tessellated by the asset worker')
})
