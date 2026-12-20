import type { STLQuestService } from '../core/services'
import type { PendingOperation } from '../core/types'
import { logger } from './logger'

type CopyingRuntime = { service: Pick<STLQuestService, 'copyStoreModels'>; assetQueue: { enqueue(requestId: string): Promise<void> } }

/**
 * Copies the models store requests wait on without holding up the caller's answer, then queues each copy's previews.
 * The returned promise settles when they are done, for tests; a copy that a restart interrupts finishes on recovery.
 */
export function copyStoreModelsLater(runtime: CopyingRuntime, copies: PendingOperation[]) {
  if (!copies.length) return Promise.resolve()
  return (async () => {
    for (const requestId of await runtime.service.copyStoreModels(copies)) await runtime.assetQueue.enqueue(requestId)
  })().catch((error: unknown) => logger.error({ err: error, event: 'store_model_copy_failed' }, 'store model copies failed'))
}
