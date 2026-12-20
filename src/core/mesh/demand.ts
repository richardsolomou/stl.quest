/**
 * What a mesh parse is about to hold, told before it allocates for the mesh: the most triangles it can return, and the
 * bytes it holds at its peak, its file included, as far as it knows yet. A parse that learns more as it goes, such as a
 * 3MF's, tells again before each step that grows, and never holds more than its last demand said. A format whose file
 * bounds both, such as an STL, tells nothing.
 */
export type MeshDemand = { triangles: number; bytes: number }

/** Told each demand as a parse learns it. It throws `MeshDemandRefused` to stop a parse that would hold too much. */
export type MeshDemandCheck = (demand: MeshDemand) => void

/**
 * A pass stopped before it held more than it reserved. `bytes` is what the whole pass needs, and `withoutPreview` what
 * it needs without its preview, which is `bytes` for a pass that makes none.
 */
export class MeshDemandRefused extends Error {
  constructor(
    readonly bytes: number,
    readonly triangles: number,
    readonly withoutPreview = bytes,
  ) {
    super(`model needs ${bytes} bytes of the asset memory budget`)
    this.name = 'MeshDemandRefused'
  }
}
