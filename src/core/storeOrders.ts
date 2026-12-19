/** Online stores whose paid orders arrive by webhook. */
export const STORE_PROVIDERS = ['shopify', 'woocommerce'] as const
export type StoreProvider = (typeof STORE_PROVIDERS)[number]

export function isStoreProvider(value: unknown): value is StoreProvider {
  return (STORE_PROVIDERS as readonly unknown[]).includes(value)
}

export const MAX_STORE_CONNECTIONS = 10

/** A paid order as its store sends it, reduced to the products it names. */
export type StoreOrder = {
  id: string
  /** What the store calls the order, such as `#1001`. */
  number: string
  lines: StoreOrderLine[]
}

export type StoreOrderLine = {
  id: string
  productId?: string
  title: string
  quantity: number
}

/** What a store product prints as, chosen by an admin. */
export type StoreProductLink = {
  productId: string
  /** Whether its orders are printed; a product that is not keeps its model and material for when it is again. */
  printed: boolean
  /** The request whose model each order of this product copies. */
  modelRequestId?: string
  /** The material it prints in, which also names its print type; without one, the print type's default material. */
  consumableId?: string
}

/** A store connection as Settings shows it; its credentials never leave the server. */
export type StoreConnectionView = {
  id: string
  provider: StoreProvider
  /** The shop's domain or site URL. */
  shop: string
  createdAt: number
  receivedAt?: number
}

/** A request whose model a store product can print. */
export type StoreModelView = { id: string; name: string; fileName: string; archived: boolean }

/** A product seen in orders, with its link once someone made one, and how many orders named it. */
export type StoreProductView = {
  connectionId: string
  productId: string
  title: string
  link?: StoreProductLink
  orders: number
}

const SHOPIFY_DOMAIN = '.myshopify.com'

/**
 * A Shopify store's `<handle>.myshopify.com` domain from what someone typed: the handle, the domain, or a URL on it.
 * Anything else, a custom domain included, is undefined, since only the myshopify.com domain serves the Admin API.
 */
export function shopifyShop(input: string) {
  const trimmed = input.trim().toLowerCase()
  if (!trimmed) return undefined
  let hostname: string
  try {
    hostname = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed.includes('.') ? trimmed : trimmed + SHOPIFY_DOMAIN}`).hostname
  } catch {
    return undefined
  }
  if (!hostname.endsWith(SHOPIFY_DOMAIN)) return undefined
  return /^[a-z0-9][a-z0-9-]*$/.test(hostname.slice(0, -SHOPIFY_DOMAIN.length)) ? hostname : undefined
}

/**
 * A WooCommerce site's `https://` address from what someone typed, with any subfolder WordPress lives in and no trailing
 * slash. Plain http is undefined, since the REST API takes its keys over https only, and so is an address with
 * credentials, a query or a fragment. A host without a dot, such as a site on a self-hosted install's own network, needs
 * its `https://` typed, so a bare word is not taken for one.
 */
export function wooCommerceSite(input: string) {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  const typedScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  let url: URL
  try {
    url = new URL(typedScheme ? trimmed : `https://${trimmed}`)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return undefined
  if (!typedScheme && !url.hostname.includes('.')) return undefined
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** How a provider names a store from what someone typed, or undefined when it names none. */
export function storeShop(provider: StoreProvider, input: string) {
  return provider === 'shopify' ? shopifyShop(input) : wooCommerceSite(input)
}
