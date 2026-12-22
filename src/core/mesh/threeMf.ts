import * as THREE from 'three'
import { isModelPart, readThreeMfArchive, scanModelXml } from './threeMfArchive'
import { XMLParser } from 'fast-xml-parser'
import { MeshDemandRefused, type MeshDemandCheck } from './demand'
import { InvalidMeshError } from './stl'

type XmlNode = Record<string, unknown>

const array = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value])

export function isThreeMf(file: Uint8Array) {
  return file.byteLength >= 4 && file[0] === 0x50 && file[1] === 0x4b && file[2] === 0x03 && file[3] === 0x04
}

// Run one parse stage, converting an unexpected fault into an InvalidMeshError that names the
// stage and keeps the original error as its cause. An InvalidMeshError already carries a precise
// message, so it passes through unchanged, and so does a caller's refusal of what the parse would hold.
// The stage name and cause tell us which 3MF feature broke instead of collapsing every failure into one opaque message.
function stage<T>(name: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof InvalidMeshError || error instanceof MeshDemandRefused) throw error
    throw new InvalidMeshError(`could not parse 3MF (${name})`, { cause: error })
  }
}

/**
 * What the XML parser holds for each tag it reads, building its element and attributes, and its working set beside
 * them, measured in resident memory at 440 to 510 bytes a tag and up to 64 MiB on models of 250 thousand to 580
 * thousand triangles.
 */
const THREE_MF_TAG_BYTES = 512
const THREE_MF_PARSER_BYTES = 64 * 1024 * 1024
/**
 * The fewest inflated bytes a tag took in those models, 41, rounded down, which guesses a part's tags from its size
 * before it is inflated, so a pass reserves early for what its parse will likely hold, rather than once for its text
 * and again for its tags. A part of shorter tags tells more once they are counted.
 */
const LIKELY_BYTES_PER_TAG = 40
/**
 * The most of a mesh's tags that are likely triangles: two in three, on a closed surface of half a vertex a triangle.
 * A mesh whose corners share fewer vertices holds fewer triangles a tag.
 */
const LIKELY_TRIANGLES_PER_TAG = 2 / 3

const MAX_TRIANGLES = 1_000_000
const MAX_VERTICES = 3_000_000

/** What writing the build holds: the parse, the 36-byte triangles it places, and one placed mesh's vertices in double precision. */
const writingBytes = (parsed: number, triangles: number, vertices: number) => parsed + triangles * 36 + vertices * 24

/**
 * Parses a 3MF's build into one triangle list. `check` learns what the parse holds three times before it grows: by the
 * model parts' size in the ZIP's directory before they are inflated; by their tags before the XML parser builds them;
 * and by the triangles the build places, counted through its components, before they are written. The first two guess
 * what writing will likely hold, from the tags the parts' size likely holds and then from those counted, so a pass
 * that reserves again does it once, rather than once for each step.
 */
export function parseThreeMf(file: Uint8Array, check?: MeshDemandCheck): Float32Array {
  // A part's text may take two bytes a character, beside the inflated bytes it was decoded from.
  const parseBytes = (inflated: number, tags: number) => file.byteLength + inflated * 3 + THREE_MF_PARSER_BYTES + tags * THREE_MF_TAG_BYTES
  // What writing likely holds once the parse holds `parsed`, if the build places each of `triangles` once and the
  // rest of the tags are one mesh's vertices.
  const likelyWriting = (parsed: number, tags: number, triangles: number) => ({
    triangles,
    bytes: writingBytes(parsed, triangles, tags - triangles),
  })
  const archive = stage('unzip', () =>
    readThreeMfArchive(
      file,
      isModelPart,
      check &&
        ((inflated) => {
          const likelyTags = Math.ceil(inflated / LIKELY_BYTES_PER_TAG)
          const likelyTriangles = Math.min(MAX_TRIANGLES, Math.ceil(likelyTags * LIKELY_TRIANGLES_PER_TAG))
          check({
            triangles: 0,
            bytes: parseBytes(inflated, 0),
            likely: likelyWriting(parseBytes(inflated, likelyTags), likelyTags, likelyTriangles),
          })
        }),
    ),
  )
  const parts = Object.entries(archive).map(([name, bytes]) => ({ name, bytes, ...stage('xml', () => scanModelXml(bytes)) }))
  const tags = parts.reduce((total, part) => total + part.tags, 0)
  const parsedBytes = parseBytes(
    parts.reduce((total, part) => total + part.bytes.byteLength, 0),
    tags,
  )
  const triangleTags = Math.min(
    MAX_TRIANGLES,
    parts.reduce((total, part) => total + part.triangles, 0),
  )
  check?.({ triangles: triangleTags, bytes: parsedBytes, likely: likelyWriting(parsedBytes, tags, triangleTags) })
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: true })
  const models = new Map<string, { model: XmlNode; objects: Map<string, XmlNode> }>()
  for (const part of parts) {
    const parsed = stage('xml', () => parser.parse(part.xml)) as { model?: XmlNode }
    if (parsed.model) {
      const resources = parsed.model.resources as XmlNode | undefined
      const objects = new Map(array(resources?.object as XmlNode | XmlNode[] | undefined).map((object) => [String(object.id), object]))
      models.set(normalizePartName(part.name), { model: parsed.model, objects })
    }
  }
  return stage('geometry', () => {
    const mainName = [...models.keys()].find((name) => name.toLowerCase() === '3d/3dmodel.model') ?? models.keys().next().value
    if (!mainName) throw new InvalidMeshError('3MF does not contain a model')

    // Walks the build through its components, as many times as an object is placed, giving `place` each mesh placed.
    const walk = (place: (vertices: XmlNode[], triangles: XmlNode[], matrix: THREE.Matrix4, scale: number) => void) => {
      let visits = 0
      let remainingVertices = MAX_VERTICES
      let placed = 0
      let largest = 0
      const appendObject = (modelName: string, id: string, parent: THREE.Matrix4, stack = new Set<string>()) => {
        if (++visits > 65_536 || stack.size >= 128) throw new InvalidMeshError('3MF exceeds the component budget')
        const part = models.get(modelName)
        if (!part) throw new InvalidMeshError('3MF references a missing model part')
        const { model, objects } = part
        const scale = unitScale(typeof model.unit === 'string' ? model.unit : 'millimeter')
        const objectKey = `${modelName}:${id}`
        if (stack.has(objectKey)) throw new InvalidMeshError('3MF contains recursive components')
        const object = objects.get(id)
        if (!object) throw new InvalidMeshError('3MF references a missing object')
        const nextStack = new Set(stack).add(objectKey)
        const mesh = object.mesh as XmlNode | undefined
        if (mesh) {
          const vertices = array((mesh.vertices as XmlNode | undefined)?.vertex as XmlNode | XmlNode[] | undefined)
          const triangles = array((mesh.triangles as XmlNode | undefined)?.triangle as XmlNode | XmlNode[] | undefined)
          remainingVertices -= vertices.length
          if (remainingVertices < 0 || placed + triangles.length > MAX_TRIANGLES)
            throw new InvalidMeshError('3MF exceeds the geometry budget')
          placed += triangles.length
          largest = Math.max(largest, vertices.length)
          place(vertices, triangles, parent, scale)
        }
        const components = object.components as XmlNode | undefined
        for (const component of array(components?.component as XmlNode | XmlNode[] | undefined)) {
          const componentPath = component['p:path'] ?? component.path
          const componentModel = typeof componentPath === 'string' ? normalizePartName(componentPath) : modelName
          appendObject(
            componentModel,
            String(component.objectid),
            parent.clone().multiply(transform(component.transform, scale)),
            nextStack,
          )
        }
      }

      const model = models.get(mainName)!.model
      const scale = unitScale(typeof model.unit === 'string' ? model.unit : 'millimeter')
      const build = model.build as XmlNode | undefined
      for (const item of array(build?.item as XmlNode | XmlNode[] | undefined)) {
        appendObject(mainName, String(item.objectid), transform(item.transform, scale))
      }
      return { triangles: placed, largestMesh: largest }
    }

    const counted = walk(() => undefined)
    check?.({ triangles: counted.triangles, bytes: writingBytes(parsedBytes, counted.triangles, counted.largestMesh) })
    if (!counted.triangles) throw new InvalidMeshError('empty 3MF')
    const positions = new Float32Array(counted.triangles * 9)
    let written = 0
    walk((vertices, triangles, matrix, scale) => {
      written = appendMesh(vertices, triangles, matrix, scale, positions, written)
    })
    center(positions)
    return positions
  })
}

function normalizePartName(name: string) {
  return name.replace(/^\/+/, '')
}

/** Writes a placed mesh's triangles into `output` from `offset`, returning where they end. */
function appendMesh(source: XmlNode[], triangles: XmlNode[], matrix: THREE.Matrix4, scale: number, output: Float32Array, offset: number) {
  const vertices = new Float64Array(source.length * 3)
  const point = new THREE.Vector3()
  source.forEach((vertex, index) => {
    point.set(Number(vertex.x) * scale, Number(vertex.y) * scale, Number(vertex.z) * scale).applyMatrix4(matrix)
    vertices[index * 3] = point.x
    vertices[index * 3 + 1] = point.y
    vertices[index * 3 + 2] = point.z
  })
  for (const triangle of triangles) {
    for (const key of ['v1', 'v2', 'v3']) {
      const vertex = Number(triangle[key])
      if (!Number.isInteger(vertex) || vertex < 0 || vertex >= source.length) throw new InvalidMeshError('3MF contains an invalid triangle')
      output[offset++] = vertices[vertex * 3]
      output[offset++] = vertices[vertex * 3 + 1]
      output[offset++] = vertices[vertex * 3 + 2]
    }
  }
  return offset
}

function transform(value: unknown, scale: number) {
  if (typeof value !== 'string' || !value.trim()) return new THREE.Matrix4()
  const values = value.trim().split(/\s+/).map(Number)
  if (values.length !== 12 || values.some((entry) => !Number.isFinite(entry))) throw new InvalidMeshError('invalid 3MF transform')
  return new THREE.Matrix4().set(
    values[0],
    values[3],
    values[6],
    values[9] * scale,
    values[1],
    values[4],
    values[7],
    values[10] * scale,
    values[2],
    values[5],
    values[8],
    values[11] * scale,
    0,
    0,
    0,
    1,
  )
}

function unitScale(unit: string) {
  return { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }[unit] ?? 1
}

function center(positions: Float32Array) {
  const box = new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(positions, 3))
  const midpoint = box.getCenter(new THREE.Vector3())
  for (let index = 0; index < positions.length; index += 3) {
    positions[index] -= midpoint.x
    positions[index + 1] -= midpoint.y
    positions[index + 2] -= midpoint.z
  }
}
