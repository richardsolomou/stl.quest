import { expect, it } from 'vitest'
import { parseModelPositions } from './model'
import { InvalidMeshError } from './stl'

it('refuses to read a STEP file as a mesh', () => {
  const step = new TextEncoder().encode('\uFEFF\nISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n')
  expect(() => parseModelPositions(step)).toThrow(InvalidMeshError)
})
