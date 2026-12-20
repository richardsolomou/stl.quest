import type { MeshDemandCheck } from './demand'
import { InvalidMeshError } from './stl'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'

export const MAX_PREVIEW_TRIANGLES = 1_000_000
const MAGIC = 0x50484d32
const HEADER_BYTES = 44
const VERTEX_STRIDE = 8

export async function encodePreviewMesh(positions: Float32Array, indices: Uint32Array): Promise<Uint8Array> {
  if (indices.length % 3 !== 0) throw new Error('preview mesh indices must contain triangles')
  if (indices.length === 0) throw new Error('preview mesh must contain triangles')

  const bounds = meshBounds(positions, indices)
  // Typed arrays rather than an array per vertex and corner, or a Map from position to vertex, so a preview at the
  // triangle cap holds tens of megabytes rather than hundreds while it is encoded. A vertex is at most one a corner, so
  // the buffers are sized for that. Vertices keep the order their first corner reads them in.
  const quantizedVertices = new Uint8Array(indices.length * VERTEX_STRIDE)
  const quantizedView = new DataView(quantizedVertices.buffer)
  const indexedTriangles = new Uint32Array(indices.length)
  // An open-addressing table from a quantized position to its vertex plus one, at most two thirds full.
  const slots = new Uint32Array(2 ** Math.ceil(Math.log2(indices.length * 1.5)))
  const slotMask = slots.length - 1
  const quantize = (source: number, axis: number) => {
    const minimum = bounds[axis]
    const extent = bounds[axis + 3] - minimum
    return extent === 0 ? 0 : Math.round(((positions[source * 3 + axis] - minimum) / extent) * 65_535)
  }
  let vertexCount = 0
  for (let target = 0; target < indices.length; target++) {
    const source = indices[target]
    if (source * 3 + 2 >= positions.length) throw new Error('preview mesh index is out of bounds')
    const x = quantize(source, 0)
    const y = quantize(source, 1)
    const z = quantize(source, 2)
    let slot = (Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d)) & slotMask
    let vertex = -1
    while (slots[slot] !== 0) {
      const candidate = slots[slot] - 1
      const offset = candidate * VERTEX_STRIDE
      if (
        quantizedView.getUint16(offset, true) === x &&
        quantizedView.getUint16(offset + 2, true) === y &&
        quantizedView.getUint16(offset + 4, true) === z
      ) {
        vertex = candidate
        break
      }
      slot = (slot + 1) & slotMask
    }
    if (vertex === -1) {
      vertex = vertexCount++
      slots[slot] = vertex + 1
      quantizedView.setUint16(vertex * VERTEX_STRIDE, x, true)
      quantizedView.setUint16(vertex * VERTEX_STRIDE + 2, y, true)
      quantizedView.setUint16(vertex * VERTEX_STRIDE + 4, z, true)
    }
    indexedTriangles[target] = vertex
  }
  const vertices = quantizedVertices.subarray(0, vertexCount * VERTEX_STRIDE)

  await MeshoptEncoder.ready
  const encodedVertices = MeshoptEncoder.encodeVertexBuffer(vertices, vertexCount, VERTEX_STRIDE)
  const encodedIndices = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(indexedTriangles.buffer), indexedTriangles.length, 4)
  const output = new Uint8Array(HEADER_BYTES + encodedVertices.length + encodedIndices.length)
  const view = new DataView(output.buffer)
  view.setUint32(0, MAGIC)
  view.setUint32(4, indices.length / 3, true)
  view.setUint32(8, vertexCount, true)
  view.setUint32(12, encodedVertices.length, true)
  view.setUint32(16, encodedIndices.length, true)
  for (let axis = 0; axis < bounds.length; axis++) view.setFloat32(20 + axis * 4, bounds[axis], true)
  output.set(encodedVertices, HEADER_BYTES)
  output.set(encodedIndices, HEADER_BYTES + encodedVertices.length)
  return output
}

/** Reads a preview mesh, or undefined when `file` holds none. `check` learns what it holds from its header first. */
export async function decodePreviewMesh(file: Uint8Array, check?: MeshDemandCheck): Promise<Float32Array | undefined> {
  if (file.byteLength < HEADER_BYTES) return undefined
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const magic = view.getUint32(0)
  if (magic !== MAGIC) return undefined

  const triangleCount = view.getUint32(4, true)
  const vertexCount = view.getUint32(8, true)
  if (triangleCount > MAX_PREVIEW_TRIANGLES || vertexCount > triangleCount * 3)
    throw new InvalidMeshError('preview exceeds the geometry budget')
  const vertexBytes = view.getUint32(12, true)
  const indexBytes = view.getUint32(16, true)
  if (!triangleCount || !vertexCount || HEADER_BYTES + vertexBytes + indexBytes !== file.byteLength) {
    throw new Error('invalid preview mesh length')
  }
  const bounds = previewBounds(view, 20)
  // The decoder copies the file in and the vertices and indices out of its WebAssembly heap, beside the triangle list.
  const decoded = vertexCount * VERTEX_STRIDE + triangleCount * 3 * 4
  check?.({ triangles: triangleCount, bytes: file.byteLength * 2 + decoded * 2 + triangleCount * 9 * 4 })
  const vertices = new Uint8Array(vertexCount * VERTEX_STRIDE)
  const indices = new Uint8Array(triangleCount * 3 * 4)
  await MeshoptDecoder.ready
  MeshoptDecoder.decodeVertexBuffer(vertices, vertexCount, VERTEX_STRIDE, file.subarray(HEADER_BYTES, HEADER_BYTES + vertexBytes))
  MeshoptDecoder.decodeIndexBuffer(indices, triangleCount * 3, 4, file.subarray(HEADER_BYTES + vertexBytes))

  const vertexView = new DataView(vertices.buffer)
  const indexView = new DataView(indices.buffer)
  const positions = new Float32Array(triangleCount * 9)
  for (let target = 0; target < triangleCount * 3; target++) {
    const vertex = indexView.getUint32(target * 4, true)
    if (vertex >= vertexCount) throw new Error('invalid preview mesh index')
    for (let axis = 0; axis < 3; axis++) {
      const minimum = bounds[axis]
      const extent = bounds[axis + 3] - minimum
      positions[target * 3 + axis] = minimum + (vertexView.getUint16(vertex * VERTEX_STRIDE + axis * 2, true) / 65_535) * extent
    }
  }
  return positions
}

function meshBounds(positions: Float32Array, indices: Uint32Array): number[] {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (const index of indices) {
    if (index * 3 + 2 >= positions.length) throw new Error('preview mesh index is out of bounds')
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[index * 3 + axis]
      if (value < bounds[axis]) bounds[axis] = value
      if (value > bounds[axis + 3]) bounds[axis + 3] = value
    }
  }
  return bounds
}

function previewBounds(view: DataView, offset: number): number[] {
  const bounds = Array.from({ length: 6 }, (_, axis) => view.getFloat32(offset + axis * 4, true))
  for (let axis = 0; axis < 3; axis++) {
    if (!Number.isFinite(bounds[axis]) || !Number.isFinite(bounds[axis + 3]) || bounds[axis] > bounds[axis + 3]) {
      throw new Error('invalid preview mesh bounds')
    }
  }
  return bounds
}
