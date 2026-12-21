import { strToU8, zipSync } from 'fflate'
import { encodePreviewMesh } from '../../src/core/mesh/previewMesh'
import { exportBinaryStl } from '../../src/core/mesh/stl'

/** A wavy `size` × `size` grid: about half a vertex a triangle, as a closed surface has. */
function grid(size: number) {
  const vertices: number[] = []
  for (let y = 0; y <= size; y++)
    for (let x = 0; x <= size; x++) vertices.push(x * 0.05, y * 0.05, Math.sin(x * 0.07) * Math.cos(y * 0.05) * 3)
  const triangles: number[] = []
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const corner = y * (size + 1) + x
      triangles.push(corner, corner + 1, corner + size + 2, corner, corner + size + 2, corner + size + 1)
    }
  return { vertices, triangles }
}

/**
 * A 3MF of a grid placed `copies` times through components. Its XML deflates to a few bytes a triangle, and each copy
 * places the triangles again, so it holds many more triangles a byte than an STL. Its vertices are written to `digits`
 * decimal places, so more makes longer tags.
 */
export function denseThreeMf(size: number, copies = 1, digits = 4) {
  const { vertices, triangles } = grid(size)
  const vertexXml: string[] = []
  for (let index = 0; index < vertices.length; index += 3)
    vertexXml.push(
      `<vertex x="${vertices[index].toFixed(digits)}" y="${vertices[index + 1].toFixed(digits)}" z="${vertices[index + 2].toFixed(digits)}"/>`,
    )
  const triangleXml: string[] = []
  for (let index = 0; index < triangles.length; index += 3)
    triangleXml.push(`<triangle v1="${triangles[index]}" v2="${triangles[index + 1]}" v3="${triangles[index + 2]}"/>`)
  const components = Array.from({ length: copies }, (_, copy) => `<component objectid="1" transform="1 0 0 0 1 0 0 0 1 ${copy * 20} 0 0"/>`)
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
<object id="1" type="model"><mesh><vertices>${vertexXml.join('')}</vertices><triangles>${triangleXml.join('')}</triangles></mesh></object>
<object id="2" type="model"><components>${components.join('')}</components></object>
</resources><build><item objectid="2"/></build></model>`
  return zipSync({ '[Content_Types].xml': strToU8('<Types/>'), '3D/3dmodel.model': strToU8(model) }, { level: 9 })
}

/** A grid in the preview format, which a model's preview is stored in, and which the mesh parser reads first. */
export async function previewFormatMesh(size: number) {
  const { vertices, triangles } = grid(size)
  return await encodePreviewMesh(new Float32Array(vertices), new Uint32Array(triangles))
}

/** A grid as an OBJ of quads, whose corners each name a vertex its neighbours share: about 13 bytes a triangle. */
export function gridObj(size: number) {
  const { vertices } = grid(size)
  const text: string[] = []
  for (let index = 0; index < vertices.length; index += 3)
    text.push(`v ${vertices[index].toFixed(3)} ${vertices[index + 1].toFixed(3)} ${vertices[index + 2].toFixed(3)}\n`)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const corner = y * (size + 1) + x + 1
      text.push(`f ${corner} ${corner + 1} ${corner + size + 2} ${corner + size + 1}\n`)
    }
  return strToU8(text.join(''))
}

/** A `size` × `size` grid of unit-twentieth squares as a binary STL: about half a vertex a triangle once welded. */
export function gridStl(size: number): Uint8Array {
  const positions = new Float32Array(size * size * 2 * 9)
  let index = 0
  const corner = (x: number, y: number) => positions.set([x * 0.05, y * 0.05, (x * y) % 3], index++ * 3)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      for (const [cornerX, cornerY] of [
        [x, y],
        [x + 1, y],
        [x + 1, y + 1],
        [x, y],
        [x + 1, y + 1],
        [x, y + 1],
      ])
        corner(cornerX, cornerY)
    }
  return exportBinaryStl(positions)
}

/** Triangles that share no corners as a binary STL, which weld to a vertex a corner, the most a mesh can. */
export function looseStl(triangles: number): Uint8Array {
  const positions = new Float32Array(triangles * 9)
  for (let triangle = 0; triangle < triangles; triangle++) {
    const [x, y] = [(triangle % 100) * 2, Math.floor(triangle / 100) * 2]
    positions.set([x, y, 0, x + 1, y, 0, x, y + 1, 1], triangle * 9)
  }
  return exportBinaryStl(positions)
}
