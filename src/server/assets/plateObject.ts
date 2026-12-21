import fs from 'node:fs'
import { budgetedNeed, type MeshBudget, type MeshDemand, MeshDemandRefused } from '../../core/mesh/demand'
import { parseModelPositions } from '../../core/mesh/model'
import { plateMesh, threeMfObjectXml } from '../../core/mesh/threeMfWriter'
import { plateMeshMaxVertices, platePassBytes } from '../../core/uploadLimits'
import type { MeshMemory } from './pipeline'
import { passPeak } from './step'

export type PlateObject = { id: number; name: string }
export type PlateFootprint = { width: number; depth: number }

/**
 * Converts one model and appends it to a plate's model XML, returning the footprint its copies are laid out by, and what
 * it held. A build that would hold more than it reserved of `budget` stops with `MeshDemandRefused` before it does, and
 * before it writes: as its parse tells what it holds, asking for the most vertices its mesh can weld to, and as its mesh
 * grows, for the vertices it holds.
 */
export function writePlateObject(
  file: Uint8Array,
  object: PlateObject,
  xmlPath: string,
  budget: MeshBudget,
): PlateFootprint & { meshMemory: MeshMemory } {
  const peak = passPeak(file.byteLength)
  const check = (demand: MeshDemand, vertices?: number) => {
    peak.sample()
    const sure = platePassBytes(file.byteLength, demand, vertices ?? 0)
    // Until its mesh grows, a build guesses it welds to a vertex a corner, so a rerun reserves for that at once.
    const likely =
      vertices === undefined
        ? platePassBytes(file.byteLength, { ...demand, bytes: demand.likely ?? demand.bytes }, plateMeshMaxVertices(demand.triangles))
        : undefined
    const bytes = budgetedNeed(budget, sure, likely)
    if (bytes > budget.reserved) throw new MeshDemandRefused(bytes, demand.triangles, bytes)
  }
  // The most the parse said it holds, whose garbage may still be held while the mesh is built.
  let parsed = 0
  const positions = parseModelPositions(file, (demand) => {
    parsed = Math.max(parsed, demand.bytes)
    check(demand)
  })
  const triangles = positions.length / 9
  // An STL tells nothing as it parses, so its triangles are checked here.
  check({ triangles, bytes: parsed })
  const mesh = plateMesh(positions, (vertices) => check({ triangles, bytes: parsed }, vertices))
  peak.sample()
  const descriptor = fs.openSync(xmlPath, 'a')
  try {
    for (const chunk of threeMfObjectXml(object.id, object.name, mesh)) {
      fs.writeSync(descriptor, chunk)
      peak.sample()
    }
  } finally {
    fs.closeSync(descriptor)
  }
  return {
    width: mesh.width,
    depth: mesh.depth,
    meshMemory: { triangles, peakBytes: peak.bytes() },
  }
}
