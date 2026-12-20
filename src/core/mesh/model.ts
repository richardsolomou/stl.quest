import { isObj, parseObj } from './obj'
import { isStep } from './step'
import { InvalidMeshError, parseStl } from './stl'
import { isThreeMf, parseThreeMf } from './threeMf'

export function parseModelPositions(file: Uint8Array): Float32Array {
  // Only the asset worker carries the CAD kernel; read as STL, a STEP file's text would become garbage triangles.
  if (isStep(file)) throw new InvalidMeshError('STEP files are tessellated by the asset worker')
  if (isThreeMf(file)) return parseThreeMf(file)
  if (isObj(file)) return parseObj(file)
  return parseStl(file)
}
