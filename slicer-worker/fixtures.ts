/**
 * Fixture models for the worker's tests and the image's contract check, made from a formula so no binary is committed.
 * `benchmark` is the closed, ribbed vase of the slicer research (about 60 mm wide and 45 mm tall); `box` is a plain
 * cuboid. Node runs this file directly, so it uses only erasable TypeScript.
 */

type Vertex = [number, number, number]
type Triangle = [Vertex, Vertex, Vertex]

/** The research's synthetic benchmark surface, with `rings` rings of `segments` vertices. */
export function benchmark(rings = 100, segments = 500): Triangle[] {
  const grid: Vertex[][] = []
  for (let ring = 0; ring < rings; ring += 1) {
    const z = (45 * ring) / (rings - 1)
    const row: Vertex[] = []
    for (let step = 0; step < segments; step += 1) {
      const theta = (2 * Math.PI * step) / segments
      const r = 19 + 10 * Math.sin((Math.PI * z) / 45) ** 2 + 1.2 * Math.cos(8 * theta + 0.1 * z)
      row.push([r * Math.cos(theta), r * Math.sin(theta), z])
    }
    grid.push(row)
  }
  const triangles: Triangle[] = []
  for (let ring = 0; ring < rings - 1; ring += 1) {
    const lower = grid[ring]
    const upper = grid[ring + 1]
    for (let step = 0; step < segments; step += 1) {
      const next = (step + 1) % segments
      triangles.push([lower[step], lower[next], upper[next]], [lower[step], upper[next], upper[step]])
    }
  }
  const bottom: Vertex = [0, 0, 0]
  const top: Vertex = [0, 0, 45]
  for (let step = 0; step < segments; step += 1) {
    const next = (step + 1) % segments
    triangles.push([bottom, grid[0][next], grid[0][step]], [top, grid[rings - 1][step], grid[rings - 1][next]])
  }
  return triangles
}

/** A `width` × `depth` × `height` mm box standing on the origin. */
export function box(width: number, depth: number, height: number): Triangle[] {
  const v = (x: number, y: number, z: number): Vertex => [x * width, y * depth, z * height]
  const quad = (a: Vertex, b: Vertex, c: Vertex, d: Vertex): Triangle[] => [
    [a, b, c],
    [a, c, d],
  ]
  return [
    ...quad(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)),
    ...quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)),
    ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)),
    ...quad(v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)),
    ...quad(v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)),
    ...quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)),
  ]
}

/** `triangles` as a binary STL, with zero normals. */
export function stl(triangles: Triangle[]) {
  const buffer = Buffer.alloc(84 + triangles.length * 50)
  buffer.write('STL Quest public synthetic benchmark'.padEnd(80, ' '), 0, 'ascii')
  buffer.writeUInt32LE(triangles.length, 80)
  triangles.forEach((triangle, index) => {
    let offset = 84 + index * 50 + 12
    for (const vertex of triangle)
      for (const coordinate of vertex) {
        buffer.writeFloatLE(coordinate, offset)
        offset += 4
      }
  })
  return buffer
}

/** `triangles` as a Wavefront OBJ whose faces share their vertices, so a closed surface stays closed. */
export function obj(triangles: Triangle[]) {
  const vertices = new Map<string, number>()
  const lines: string[] = []
  const faces = triangles.map((triangle) =>
    triangle.map((vertex) => {
      const line = `v ${vertex.map((coordinate) => coordinate.toFixed(5)).join(' ')}`
      let index = vertices.get(line)
      if (index === undefined) {
        index = vertices.size + 1
        vertices.set(line, index)
        lines.push(line)
      }
      return index
    }),
  )
  for (const face of faces) lines.push(`f ${face.join(' ')}`)
  return Buffer.from(`${lines.join('\n')}\n`)
}
