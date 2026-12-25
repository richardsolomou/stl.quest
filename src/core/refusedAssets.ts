import { isTessellatedFormat, modelFormat } from './assetKeys'
import type { AssetGenerationStage } from './types'

/** A stage that failed on storage. `needed` is the room its write needs when a full storage allowance refused it. */
type FailedStage = { stage: AssetGenerationStage; needed: number | null; filePath: string | null }

/**
 * The stages of one print to make again with `room` bytes left, and the bytes they take, smallest first so that a small
 * file does not wait for a large one. Every pass over a STEP model converts it whole, whatever it makes, so such a print
 * waits until all its files fit.
 */
export function stagesThatFit(stages: FailedStage[], room: number) {
  const ordered = [...stages].sort((left, right) => (left.needed ?? 0) - (right.needed ?? 0))
  const taken: AssetGenerationStage[] = []
  let bytes = 0
  for (const { stage, needed } of ordered) {
    if (bytes + (needed ?? 0) > room) break
    taken.push(stage)
    bytes += needed ?? 0
  }
  const converted = stages.some(({ filePath }) => filePath && isTessellatedFormat(modelFormat(filePath)))
  return converted && taken.length < stages.length ? { taken: [], bytes: 0 } : { taken, bytes }
}
