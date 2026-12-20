import type { Consumable } from './consumables'
import type { PrintType } from './types'
import { MAX_REQUEST_NAME_LENGTH, MAX_REQUEST_NOTES_LENGTH, MAX_REQUEST_QUANTITY } from './request'

/** Online stores whose paid orders arrive by webhook. */
export const STORE_PROVIDERS = ['shopify', 'woocommerce'] as const
export type StoreProvider = (typeof STORE_PROVIDERS)[number]

export function isStoreProvider(value: unknown): value is StoreProvider {
  return (STORE_PROVIDERS as readonly unknown[]).includes(value)
}

export const MAX_STORE_CONNECTIONS = 10

/** A paid order as its store sends it, reduced to the products it names and who bought them. */
export type StoreOrder = {
  id: string
  /** What the store calls the order, such as `#1001`. */
  number: string
  /** Who bought it, when the store says: their requests are made for them as a contact. */
  buyer?: { name: string; email: string }
  lines: StoreOrderLine[]
}

export type StoreOrderLine = {
  id: string
  productId?: string
  title: string
  /** The variant the buyer chose, such as `Red / Large`. */
  variantTitle?: string
  quantity: number
  /** What the buyer chose or typed for the line: the variant's options, which have no name, and named properties. */
  options?: { name: string; value: string }[]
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
/** Where a request a store order made came from: the store's platform and the order's number, as the store shows it. */
export type RequestStoreOrder = { provider: StoreProvider; orderNumber: string }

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

/** Each provider's name as people know it, for a request's notes. */
export const STORE_PROVIDER_NAMES: Record<StoreProvider, string> = { shopify: 'Shopify', woocommerce: 'WooCommerce' }

/**
 * Where the shop's admin opens an order, so a request made from it links back. WooCommerce's classic order screen
 * redirects to the newer one on a site that stores orders in their own tables, so one address serves both.
 */
export function storeOrderUrl(provider: StoreProvider, shop: string, orderId: string) {
  const id = encodeURIComponent(orderId)
  return provider === 'shopify' ? `https://${shop}/admin/orders/${id}` : `${shop}/wp-admin/post.php?post=${id}&action=edit`
}

// An option that names something other than material or colour, such as a size, never picks a material.
const MATERIAL_OPTION = /^(colou?r|material|filament|resin)$/i

/**
 * The one material in use that an order line's options name, by its name or colour: an unnamed variant option, or a
 * property named colour or material. Undefined when none or several match, so a guess never picks the wrong spool.
 */
export function lineMaterial(line: Pick<StoreOrderLine, 'options'>, consumables: Consumable[]) {
  const candidates = consumables.filter(
    (consumable) => !consumable.archived && (consumable.kind === 'filament' || consumable.kind === 'resin'),
  )
  for (const option of line.options ?? []) {
    if (option.name && !MATERIAL_OPTION.test(option.name.trim())) continue
    const value = normalized(option.value)
    if (!value) continue
    const matches = candidates.filter((consumable) => materialNames(consumable).includes(value))
    if (matches.length === 1) return matches[0] as Consumable & { kind: PrintType }
  }
  return undefined
}

function materialNames(consumable: Consumable) {
  const names = [consumable.name, consumable.name.split(' · ').at(-1)]
  if (consumable.kind === 'filament' && consumable.colour) names.push(consumable.colour.name)
  return names.map((name) => normalized(name ?? ''))
}

function normalized(value: string) {
  return value.trim().toLocaleLowerCase()
}

/** How a store-made request's notes name things, in the workspace's language. */
export type StoreRequestText = { order: (provider: string, number: string) => string; ordered: (quantity: number) => string }

/**
 * What a printed order line asks for: its product and variant as the name, its quantity as copies, the order as the
 * source link and, with what the buyer chose, as notes. A line past the request limit asks for as many copies as a
 * request can hold, and its notes say how many were ordered.
 */
export function lineRequest(
  provider: StoreProvider,
  order: Pick<StoreOrder, 'number'>,
  line: StoreOrderLine,
  orderUrl: string,
  text: StoreRequestText,
) {
  const label = text.order(STORE_PROVIDER_NAMES[provider], order.number)
  const name = line.variantTitle ? `${line.title} — ${line.variantTitle}` : line.title
  const notes = [
    label,
    ...(line.quantity > MAX_REQUEST_QUANTITY ? [text.ordered(line.quantity)] : []),
    ...(line.options ?? []).filter((option) => option.name).map((option) => `${option.name}: ${option.value}`),
  ].join('\n')
  return {
    name: name.trim().slice(0, MAX_REQUEST_NAME_LENGTH) || label.slice(0, MAX_REQUEST_NAME_LENGTH),
    quantity: Math.min(line.quantity, MAX_REQUEST_QUANTITY),
    notes: notes.slice(0, MAX_REQUEST_NOTES_LENGTH),
    sourceUrl: orderUrl,
  }
}
