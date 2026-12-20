import { ASSET_GENERATION_MEMORY_MULTIPLIER } from '../uploadLimits'
import type { MeshDemandCheck } from './demand'
import { InvalidMeshError } from './stl'

// Decoding a whole OBJ into one string (as three-stdlib's OBJLoader does) costs about 20x the
// file size in heap and fails outright past V8's maximum string length, so the parser walks
// bounded chunks that end on a line break and keeps geometry in typed arrays.
const CHUNK_BYTES = 1 << 20
const MAX_LINE_BYTES = 1 << 20
const LINE_FEED = 0x0a
const CARRIAGE_RETURN = 0x0d
const BACKSLASH = 0x5c
// Fanned n-gons can turn a few bytes of face indices into 36 bytes of triangle positions each, so
// output is capped at the share of the asset memory budget left after the source and the index buffer.
const MIN_POSITION_BYTES = 64 << 20
const POSITION_BYTES_PER_CORNER = 12

export function isObj(file: Uint8Array) {
  const start = afterLeadingComments(file)
  return /^[ \t]*v[ \t]+[-+\d.]/m.test(new TextDecoder().decode(file.subarray(start, start + 65_536)))
}

function afterLeadingComments(file: Uint8Array) {
  let index = 0
  while (index < file.length) {
    const byte = file[index]
    if (byte === 0x20 || byte === 0x09 || byte === LINE_FEED || byte === CARRIAGE_RETURN) index++
    else if (byte === 0x23) while (index < file.length && file[index] !== LINE_FEED && file[index] !== CARRIAGE_RETURN) index++
    else break
  }
  return index
}

/**
 * Parses an OBJ into a triangle list. Its vertices and faces are counted first, so `check` learns what the parse holds
 * before it allocates, and the arrays are allocated once at their size rather than grown.
 */
export function parseObj(file: Uint8Array, check?: MeshDemandCheck): Float32Array {
  const count = countObj(file)
  const maxCorners =
    3 *
    Math.floor(Math.max(file.byteLength * (ASSET_GENERATION_MEMORY_MULTIPLIER - 2), MIN_POSITION_BYTES) / (3 * POSITION_BYTES_PER_CORNER))
  const cornerCapacity = Math.min(count.triangles * 3, maxCorners)
  check?.({
    triangles: cornerCapacity / 3,
    // Reading the text a chunk at a time leaves about one more file of it behind before it is collected, measured in
    // resident memory at 0.8 bytes a byte on an OBJ of 2 million triangles.
    bytes: file.byteLength * 2 + count.vertices * 12 + cornerCapacity * (4 + POSITION_BYTES_PER_CORNER),
  })
  const vertices = new Float32Array(count.vertices * 3)
  const corners = new Uint32Array(cornerCapacity)
  let vertexCount = 0
  let cornerCount = 0
  const resolve = (reference: string) => {
    const index = Number.parseInt(reference, 10)
    const resolved = index > 0 ? index - 1 : vertexCount + index
    if (!Number.isInteger(index) || index === 0 || resolved < 0 || resolved >= vertexCount)
      throw new InvalidMeshError('invalid OBJ face index')
    return resolved
  }
  for (const fields of objRecords(file)) {
    if (fields[0] === 'v') {
      if (vertexCount === count.vertices) throw new Error('OBJ holds more vertices than were counted')
      vertices[vertexCount * 3] = Number.parseFloat(fields[1])
      vertices[vertexCount * 3 + 1] = Number.parseFloat(fields[2])
      vertices[vertexCount * 3 + 2] = Number.parseFloat(fields[3])
      vertexCount++
    } else if (fields.length > 3) {
      const first = resolve(fields[1])
      let previous = resolve(fields[2])
      for (let corner = 3; corner < fields.length; corner++) {
        const current = resolve(fields[corner])
        if (cornerCount === maxCorners) throw new InvalidMeshError('OBJ faces exceed the memory budget')
        if (cornerCount === corners.length) throw new Error('OBJ holds more faces than were counted')
        corners[cornerCount++] = first
        corners[cornerCount++] = previous
        corners[cornerCount++] = current
        previous = current
      }
    }
  }
  if (!cornerCount) throw new InvalidMeshError('empty OBJ')

  const positions = new Float32Array(cornerCount * 3)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let index = 0; index < positions.length; index++) {
    const value = vertices[corners[Math.floor(index / 3)] * 3 + (index % 3)]
    if (!Number.isFinite(value)) throw new InvalidMeshError('invalid OBJ vertex')
    positions[index] = value
    if (value < min[index % 3]) min[index % 3] = value
    if (value > max[index % 3]) max[index % 3] = value
  }
  for (let index = 0; index < positions.length; index++) positions[index] -= (min[index % 3] + max[index % 3]) / 2
  return positions
}

/**
 * The most vertices and triangles `objRecords` can yield, counted from the bytes without decoding them. Every byte
 * outside ASCII counts as a separator, so the count never falls below the records' own, which split on Unicode spaces
 * too: a byte that is not one only splits a field the records keep whole, and adds a corner they lack.
 */
export function countObj(file: Uint8Array) {
  let vertices = 0
  let triangles = 0
  let fields = 0
  let first = 0
  let field = false
  const endLine = () => {
    if (first === 0x76) vertices++
    else if (first === 0x66 && fields > 3) triangles += fields - 3
    fields = 0
    first = 0
    field = false
  }
  for (let index = 0; index < file.length; index++) {
    const byte = file[index]
    if (byte === BACKSLASH && (file[index + 1] === LINE_FEED || file[index + 1] === CARRIAGE_RETURN)) {
      // A continued line goes on past its break, which reads as a space.
      index += file[index + 1] === CARRIAGE_RETURN && file[index + 2] === LINE_FEED ? 2 : 1
      field = false
    } else if (byte === LINE_FEED || byte === CARRIAGE_RETURN) endLine()
    else if (byte === 0x20 || (byte >= 0x09 && byte <= 0x0c) || byte >= 0x80) field = false
    else if (field) {
      // A first field longer than one byte names no vertex or face.
      if (fields === 1) first = -1
    } else {
      field = true
      if (++fields === 1) first = byte
    }
  }
  endLine()
  return { vertices, triangles }
}

function* objRecords(file: Uint8Array): Generator<string[]> {
  const decoder = new TextDecoder()
  for (let start = 0; start < file.length;) {
    let end = Math.min(file.length, start + CHUNK_BYTES)
    while (end < file.length && !endsLine(file, end)) {
      if (++end - start > CHUNK_BYTES + MAX_LINE_BYTES) throw new InvalidMeshError('OBJ line too long')
    }
    const text = decoder.decode(file.subarray(start, end)).replace(/\\(?:\r\n|\r|\n)/g, ' ')
    for (const line of text.split(/\r\n|\r|\n/)) {
      const fields = line.trim().split(/\s+/)
      if (fields[0] === 'v' || fields[0] === 'f') yield fields
    }
    start = end
  }
}

function endsLine(file: Uint8Array, end: number) {
  const last = file[end - 1]
  if (last !== LINE_FEED && last !== CARRIAGE_RETURN) return false
  const breakStart = last === LINE_FEED && file[end - 2] === CARRIAGE_RETURN ? end - 2 : end - 1
  return file[breakStart - 1] !== BACKSLASH
}
