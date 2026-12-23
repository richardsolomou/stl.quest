import { isAssetMissing } from '../adapters/missingFile'
import type { AssetStore, StorageConfig } from '../core/types'
import { activeTelemetry, withServerSpan } from './optionalTelemetry'

// Looking a file up or naming its path is part of nearly every operation; these are the ones that move, list, or prove storage.
const OPERATIONS = [
  'initialize',
  'finalizeUpload',
  'finalizeUploadFrom',
  'write',
  'writeStream',
  'read',
  'remove',
  'trash',
  'purgeTrash',
  'ensureMoved',
  'sweepTrash',
  'writable',
  'inventory',
  'clear',
] as const
const measured: ReadonlySet<string | symbol> = new Set(OPERATIONS)

/** A missing file is an answer the caller expects, such as when a replay finds its work already done. */
const failure = (error: unknown) => (isAssetMissing(error) ? { outcome: 'missing', expected: true } : { outcome: 'error' })

/**
 * `store` with a span, a count, and a duration for each storage operation, by adapter and operation alone: a path holds the
 * model's file name. It stays an instance of the store's own class, which the managed store's callers check.
 */
export function tracedAssetStore<Store extends AssetStore>(store: Store, adapter: StorageConfig['adapter']): Store {
  return new Proxy(store, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target)
      if (typeof member !== 'function') return member
      const method = member.bind(target) as (...args: unknown[]) => unknown
      if (!measured.has(property)) return method
      return async (...args: unknown[]) => {
        const attributes = { adapter, operation: String(property) }
        const startedAt = performance.now()
        let outcome = 'success'
        try {
          return await withServerSpan(`storage.${attributes.operation}`, async () => await method(...args), {
            attributes: { adapter },
            failure,
          })
        } catch (error) {
          outcome = failure(error).outcome
          throw error
        } finally {
          activeTelemetry()?.count('storage.operations', { ...attributes, outcome })
          activeTelemetry()?.duration('storage.duration', performance.now() - startedAt, attributes)
        }
      }
    },
  })
}
