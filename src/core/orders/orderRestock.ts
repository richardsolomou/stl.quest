import {
  consumablesOfKind,
  consumableUnit,
  withConsumablePrice,
  type Consumable,
  type FilamentColour,
  type FilamentConsumable,
  type ResinConsumable,
} from '../consumables'
import { filamentConsumableName, type FilamentPreset } from '../filamentPresets'
import type { PriceCalculatorCurrency } from '../priceCalculator'
import { resinFromPreset, type ResinPreset } from '../resinPresets'
import { MAX_RESTOCK_SPOOLS } from '../spoolmanRestocks'
import { storeCurrency, type Store } from '../stores'
import { packSize } from '../stock'
import type { OrderLine, OrderVendor, ParsedOrder } from './orderEmail'
import { normalizedWords } from './orderText'

/** The catalogue brand each shop sells. */
export const ORDER_VENDOR_BRANDS: Record<OrderVendor, string> = { 'bambu-lab': 'Bambu Lab', formlabs: 'Formlabs', elegoo: 'ELEGOO' }

/**
 * What an order line is in the workspace: a library consumable to restock, one Spoolman manages (its spool is added
 * there instead), a catalogue filament colour or resin the library lacks, or nothing known.
 */
export type OrderLineMatch =
  | { kind: 'library'; consumableId: string }
  | { kind: 'spoolman'; consumableId: string }
  | { kind: 'catalogue'; presetId: string; colour?: FilamentColour }
  | { kind: 'unmatched' }

// Brands, packaging, and material words that say nothing about which product it is ("PLA Basic" is Elegoo's PLA).
const NOISE = new Set([
  'bambu',
  'lab',
  'bambulab',
  'elegoo',
  'formlabs',
  'filament',
  'basic',
  'refill',
  'nachfullpack',
  'spool',
  'with',
  'resin',
  'harz',
  'resine',
  'kg',
  'g',
  'mm',
])

/**
 * A product name's words, without the brand, the packaging, sizes, or a note in brackets such as "(Form 3)". Numbers
 * stay, with decimals whole, so Tough 1500 is not Tough 2000 and V4.1 is not V4. A revision in brackets stays too, so
 * "Clear Resin (V4)" is still V4.
 */
function nameWords(text: string) {
  return wholeWords(text.replace(/\([^)]*\)/g, bracketRevisions).replace(/\d+(?:[.,]\d+)?\s*(?:kg|g|mm|ml|l)\b/gi, ' ')).filter(
    (word) => !NOISE.has(word),
  )
}

/** The revisions a note in brackets states, such as V4 in "(V4)", and none of its other words. */
const bracketRevisions = (note: string) => ` ${note.match(/\bv\d+(?:[.,]\d+)?\b/gi)?.join(' ') ?? ''} `

/** A text's words with each decimal one word, so V4.1 is `v41` and never V4. */
const wholeWords = (text: string) => normalizedWords(text.replace(/(\d)[.,](\d)/g, '$1$2'))

/** A product title's words in a fixed order, so word order never matters. */
const productWords = (text: string) => nameWords(text).toSorted().join(' ')

/** The revisions a name states, such as `v41` for V4.1. */
const revisions = (words: string[]) =>
  words
    .filter((word) => /^v\d+$/.test(word))
    .toSorted()
    .join(' ')

const sameWords = (left: string | undefined, right: string | undefined) =>
  left !== undefined && right !== undefined && normalizedWords(left).join(' ') === normalizedWords(right).join(' ')

/**
 * The library filament or resin, or else the catalogue colour or resin, an order line names. The colour's code names
 * both, whatever language the shop printed its name in. Without a known code, a catalogue product matches when its
 * words are the title's in any order ("PETG HF" is HF PETG), and a colour by any of its names; a resin's catalogue name
 * holds its colour and revision ("Grey V5"). Without a catalogue product, the only library consumable of the line's
 * kind whose name holds every word of the title and colour, and no other revision, matches.
 */
export function matchOrderLine(
  vendor: OrderVendor,
  line: OrderLine,
  consumables: Consumable[],
  catalogue: readonly FilamentPreset[],
  managedBySpoolman: ReadonlySet<string>,
  resins: readonly ResinPreset[] = [],
): OrderLineMatch {
  const found = (consumableId: string): OrderLineMatch =>
    managedBySpoolman.has(consumableId) ? { kind: 'spoolman', consumableId } : { kind: 'library', consumableId }
  const named = (library: Consumable[]): OrderLineMatch => {
    const wanted = nameWords(`${line.product} ${line.colour?.name ?? ''}`)
    const matches = library.filter((item) => {
      const name = wholeWords(item.name)
      // A name of another revision never matches, so a V4 order restocks no V4.1 resin.
      if (revisions(wanted) && revisions(name) && revisions(wanted) !== revisions(name)) return false
      return wanted.every((word) => name.includes(word))
    })
    return matches.length === 1 ? found(matches[0].id) : { kind: 'unmatched' }
  }
  const brand = ORDER_VENDOR_BRANDS[vendor]
  if (line.kind === 'resin') {
    const library = consumablesOfKind(consumables, 'resin')
    const words = productWords(`${line.product} ${line.colour?.name ?? ''}`)
    const resin = resins.find((candidate) => candidate.brand === brand && productWords(candidate.name) === words)
    const stocked = resin && library.find((item) => item.resinPresetId === resin.id)
    if (stocked) return found(stocked.id)
    return resin ? { kind: 'catalogue', presetId: resin.id } : named(library)
  }
  const library = consumablesOfKind(consumables, 'filament')
  const code = line.colour?.code
  const coded = code
    ? catalogue.flatMap((candidate) => {
        const colour = candidate.brand === brand ? candidate.colors?.find((option) => option.code === code) : undefined
        return colour ? [{ preset: candidate, colour }] : []
      })[0]
    : undefined
  const words = productWords(line.product)
  const preset = coded?.preset ?? catalogue.find((candidate) => candidate.brand === brand && productWords(candidate.name) === words)
  const catalogued =
    coded?.colour ?? preset?.colors?.find(({ names }) => Object.values(names).some((name) => sameWords(name, line.colour?.name)))
  const colourName = catalogued?.names.en ?? line.colour?.name
  const stocked =
    preset && library.find((filament) => filament.filamentPresetId === preset.id && sameWords(filament.colour?.name, colourName))
  if (stocked) return found(stocked.id)
  if (preset && catalogued) return { kind: 'catalogue', presetId: preset.id, colour: { name: catalogued.names.en, hex: catalogued.hex } }
  return named(library)
}

/**
 * What one confirmed line restocks: a library consumable, a catalogue colour or resin added to the library with it, or
 * spools of a filament Spoolman manages, which the Spoolman bridge adds there.
 */
export type OrderRestockChoice =
  | { line: OrderLine; consumableId: string }
  | { line: OrderLine; add: { presetId: string; colour?: FilamentColour } }
  | { line: OrderLine; spoolman: string }

/** What confirming an order stores, in the consumables' own units and currencies. */
export type OrderRestockInput = {
  vendor: OrderVendor
  /** Catalogue colours and resins that join the library, priced from the order. */
  added: (FilamentConsumable | ResinConsumable)[]
  /** New prices, when the order is in the currency each is priced in and someone chose to take them. */
  prices: { consumableId: string; price: number }[]
  restocks: { consumableId: string; amount: number }[]
  /** Spools to add in Spoolman for filaments it manages, each holding `grams` when the order says. */
  spoolman?: { consumableId: string; spools: number; grams?: number }[]
}

/**
 * What a line holds in a consumable's unit: its stated weight per unit, a resin's stated volume or its weight over its
 * density, or else the consumable's pack size, times the quantity.
 */
export function orderLineAmount(line: OrderLine, consumable: Consumable) {
  const resin =
    consumable.kind === 'resin' && (line.millilitres ?? (line.grams ? Math.round(line.grams / consumable.densityGramsPerMl) : undefined))
  const each = consumable.kind === 'filament' && line.grams ? line.grams : resin || packSize(consumable)
  return each === undefined ? undefined : each * line.quantity
}

/** What a line cost per unit the consumable is priced in (a kilogram of filament, a litre of resin, or an item). */
export function orderLinePrice(line: OrderLine, consumable: Consumable) {
  const amount = orderLineAmount(line, consumable)
  if (line.linePrice === undefined || !amount) return undefined
  const priced = consumableUnit(consumable) === 'item' ? amount : amount / 1_000
  return Math.round((line.linePrice / priced) * 100) / 100
}

/**
 * The restocks, additions, and prices confirming an order stores. Lines for the same consumable add up, and its new
 * price is what they cost together. Prices come from the order only in the currency a consumable is priced in, its
 * store's or else the workspace's; a catalogue colour needs a workspace-currency price to join the library, so without
 * it the line is left out.
 */
export function orderRestock(
  order: Pick<ParsedOrder, 'vendor' | 'currency'>,
  choices: OrderRestockChoice[],
  context: {
    consumables: Consumable[]
    stores: Store[]
    catalogue: readonly FilamentPreset[]
    resins?: readonly ResinPreset[]
    currency: PriceCalculatorCurrency
    updatePrices: boolean
    newId: () => string
  },
): OrderRestockInput {
  const priced = (consumable: Consumable) =>
    order.currency ===
    storeCurrency(
      context.stores.find(({ id }) => id === consumable.storeId),
      context.currency,
    )
  const added = new Map<string, FilamentConsumable | ResinConsumable>()
  const totals = new Map<string, { consumable: Consumable; amount: number; cost: number; costed: number }>()
  const spoolman: NonNullable<OrderRestockInput['spoolman']> = []
  for (const choice of choices) {
    if ('spoolman' in choice) {
      spoolman.push({
        consumableId: choice.spoolman,
        spools: Math.min(choice.line.quantity, MAX_RESTOCK_SPOOLS),
        ...(choice.line.grams && { grams: choice.line.grams }),
      })
      continue
    }
    const consumable =
      'add' in choice
        ? addition(choice.add, choice.line.kind === 'resin')
        : context.consumables.find(({ id }) => id === choice.consumableId)
    if (!consumable) continue
    const amount = orderLineAmount(choice.line, consumable)
    if (!amount) continue
    const total = totals.get(consumable.id) ?? { consumable, amount: 0, cost: 0, costed: 0 }
    const price = priced(consumable) ? choice.line.linePrice : undefined
    totals.set(consumable.id, {
      consumable,
      amount: total.amount + amount,
      cost: total.cost + (price ?? 0),
      costed: total.costed + (price === undefined ? 0 : amount),
    })
  }
  const unitPrice = ({ consumable, cost, costed }: { consumable: Consumable; cost: number; costed: number }) =>
    costed ? Math.round((cost / (consumableUnit(consumable) === 'item' ? costed : costed / 1_000)) * 100) / 100 : undefined
  const entries = [...totals.values()].filter((total) => !added.has(total.consumable.id) || unitPrice(total))
  return {
    vendor: order.vendor,
    added: entries.flatMap((total) => {
      const item = added.get(total.consumable.id)
      return item ? [withConsumablePrice(item, unitPrice(total)!)] : []
    }),
    prices: context.updatePrices
      ? entries.flatMap((total) => {
          const price = unitPrice(total)
          return !added.has(total.consumable.id) && price !== undefined ? [{ consumableId: total.consumable.id, price }] : []
        })
      : [],
    restocks: entries.map(({ consumable, amount }) => ({ consumableId: consumable.id, amount })),
    ...(spoolman.length && { spoolman }),
  }

  function addition({ presetId, colour }: { presetId: string; colour?: FilamentColour }, resin: boolean) {
    const known = [...added.values()].find((item) =>
      item.kind === 'resin' ? item.resinPresetId === presetId : item.filamentPresetId === presetId && item.colour?.name === colour?.name,
    )
    if (known) return known
    if (resin) {
      const preset = context.resins?.find(({ id }) => id === presetId)
      const item = preset && resinFromPreset(context.newId(), preset)
      if (item) added.set(item.id, item)
      return item
    }
    const preset = context.catalogue.find(({ id }) => id === presetId)
    if (!preset || !colour) return undefined
    const item: FilamentConsumable = {
      id: context.newId(),
      kind: 'filament',
      name: filamentConsumableName(preset, colour),
      filamentPresetId: preset.id,
      colour,
      pricePerKg: Number.NaN,
    }
    added.set(item.id, item)
    return item
  }
}
