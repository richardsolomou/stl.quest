import { InvalidMeshError, MeshTooLargeError } from './stl'

/** A STEP file (ISO 10303-21) opens with this tag, after any byte-order mark or blank lines. */
export function isStep(file: Uint8Array) {
  return /^\uFEFF?\s*ISO-10303-21;/.test(new TextDecoder().decode(file.subarray(0, 256)))
}

/**
 * The fixed tolerance STEP files are tessellated at, in millimetres whatever unit the file uses: facets stray at most
 * 0.05 mm from the true surface, well under what a printer resolves, and turn at most 0.2 rad (about 11.5°) from one
 * another on curved faces, so small holes and fillets stay round. The volume stays within 1 % of the solid's.
 */
export const STEP_TESSELLATION = {
  linearUnit: 'millimeter',
  linearDeflectionType: 'absolute_value',
  linearDeflection: 0.05,
  angularDeflection: 0.2,
} as const

/**
 * The most triangles a STEP model may tessellate into. The fixed tolerance makes the count follow the part's physical
 * size rather than the file's, so a tiny file of a huge curved part would otherwise fill memory with copies of its mesh;
 * a 20 MB assembly came to about 600,000 triangles.
 */
export const MAX_STEP_TRIANGLES = 5_000_000

/** What the tessellator returns: one indexed mesh per body, each already placed where its assembly puts it. */
export type TessellatedStep = {
  success: boolean
  meshes?: { attributes: { position: { array: ArrayLike<number> } }; index: { array: ArrayLike<number> } }[]
}

/** Joins every body of a tessellated STEP file into the one triangle list the rest of the pipeline reads. */
export function stepPositions(result: TessellatedStep): Float32Array {
  if (!result.success) throw new InvalidMeshError('could not read STEP file')
  const meshes = result.meshes ?? []
  const corners = meshes.reduce((sum, mesh) => sum + mesh.index.array.length, 0)
  if (!corners) throw new InvalidMeshError('STEP file holds no solid geometry')
  if (corners / 3 > MAX_STEP_TRIANGLES)
    throw new MeshTooLargeError(`STEP model tessellates into ${corners / 3} triangles; the limit is ${MAX_STEP_TRIANGLES}`)
  const positions = new Float32Array(corners * 3)
  let offset = 0
  for (const mesh of meshes) {
    const vertices = mesh.attributes.position.array
    const indices = mesh.index.array
    for (let corner = 0; corner < indices.length; corner++) {
      const vertex = indices[corner] * 3
      positions[offset++] = vertices[vertex]
      positions[offset++] = vertices[vertex + 1]
      positions[offset++] = vertices[vertex + 2]
    }
  }
  return positions
}
