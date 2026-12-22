/**
 * What a mesh parse is about to hold, told before it allocates for the mesh: the most triangles it can return, and the
 * bytes it holds at its peak, its file included, as far as it knows yet. A parse that learns more as it goes, such as a
 * 3MF's, tells again before each step that grows, and never holds more than its last demand said. A format whose file
 * bounds both, such as an STL, tells nothing. A parse that can only guess yet what its later steps will hold, such as a
 * 3MF before it is inflated, tells the guess as `likely`, its triangles and its peak, so a pass that reserves again
 * reserves for them rather than once for each step. Only `bytes` is sure, so only it fails a pass as too large.
 */
export type MeshDemand = { triangles: number; bytes: number; likely?: { triangles: number; bytes: number } }

/** Told each demand as a parse learns it. It throws `MeshDemandRefused` to stop a parse that would hold too much. */
export type MeshDemandCheck = (demand: MeshDemand) => void

/** What a pass reserved of the asset memory budget, and the whole budget. */
export type MeshBudget = { reserved: number; limit: number }

/**
 * What a pass asks of `budget`: what it surely holds, or what a guess says it likely holds, whichever is more. A guess
 * asks for no more than the whole budget, so only what a pass surely holds is ever more than it.
 */
export function budgetedNeed(budget: MeshBudget, sure: number, likely?: number) {
  return likely === undefined ? sure : Math.max(sure, Math.min(budget.limit, likely))
}

/**
 * A pass stopped before it held more than it reserved. `bytes` is what the whole pass needs, and `withoutPreview` what
 * it needs without its preview, which is `bytes` for a pass that makes none. A guess asks for no more than the whole
 * budget, so either is more than it only when the pass surely needs it.
 */
export class MeshDemandRefused extends Error {
  constructor(
    readonly bytes: number,
    readonly triangles: number,
    readonly withoutPreview: number,
  ) {
    super(`model needs ${bytes} bytes of the asset memory budget`)
    this.name = 'MeshDemandRefused'
  }
}
