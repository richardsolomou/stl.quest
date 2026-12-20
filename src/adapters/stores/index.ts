import type { StoreProvider } from '../../core/storeOrders'
import type { StoreAdapter } from './adapter'
import { shopifyAdapter } from './shopify'
import { wooCommerceAdapter } from './woocommerce'

export { StoreRequestError, type StoreAdapter } from './adapter'

/** Each provider's adapter. */
export const storeAdapters: Record<StoreProvider, StoreAdapter<unknown>> = {
  shopify: shopifyAdapter(),
  woocommerce: wooCommerceAdapter(),
}
