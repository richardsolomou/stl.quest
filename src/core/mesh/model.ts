import type { MeshDemandCheck } from './demand'
import { isObj, parseObj } from './obj'
import { isStep } from './step'
import { InvalidMeshError, parseStl } from './stl'
import { isThreeMf, parseThreeMf } from './threeMf'

/**
 * Reads a mesh file of whatever format its content is. `check` learns what a 3MF or OBJ parse holds before it allocates
 * for the mesh. An STL's file bounds both, at 50 bytes a binary triangle and more as text, so it tells nothing.
 */
export function parseModelPositions(file: Uint8Array, check?: MeshDemandCheck): Float32Array {
  // Only the asset worker carries the CAD kernel; read as STL, a STEP file's text would become garbage triangles.
  if (isStep(file)) throw new InvalidMeshError('STEP files are tessellated by the asset worker')
  if (isThreeMf(file)) return parseThreeMf(file, check)
  if (isObj(file)) return parseObj(file, check)
  return parseStl(file)
}
