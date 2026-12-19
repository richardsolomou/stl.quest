import type { StoreProvider } from '../../core/storeOrders'
import type { StoreAdapter } from './adapter'
import { shopifyAdapter } from './shopify'

export { StoreRequestError, type StoreAdapter, type StoreCredentialInput } from './adapter'

/** Each provider's adapter. */
export const storeAdapters: Record<StoreProvider, StoreAdapter<unknown>> = {
  shopify: shopifyAdapter(),
}
