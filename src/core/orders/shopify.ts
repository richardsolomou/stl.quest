import type { OrderLine, OrderParser, OrderVendor } from './orderEmail'
import { EACH, formIn, gramsIn, millilitresIn, moneyIn, quantityIn, stripMoney, stripQuantity, TOTALS } from './orderText'

const RESIN = /\b(resin|harz|résine|resina)\b/i
// The filament materials the catalogue sells, alone or with a grade and a fibre fill ("PA6-GF", "PAHT-CF", "PLA+"), as a
// whole word, so a "PEI" sheet, a "Pack" of nozzles, or a "Part" cooling fan is not filament.
const FILAMENT =
  /(?<![\p{L}\d])(?:filament|nylon|(?:pla|petg|pctg|pet|abs|asa|tpu|tpe|hips|pva|pvb|pc|pp|ppa|pps|pa(?:ht)?\d{0,2})\+?(?:-(?:cf|gf)\d*)?)(?![\p{L}\d])/iu

/**
 * Shopify's default order confirmation, which Formlabs and Elegoo both send, lists each product as its title and
 * quantity ("Grey Resin V5 × 2"), then its variant ("1 L - Form 4"), then the line's price; it can also print it all
 * on one line ("Title - Variant × 2", or "2x Title - Variant €12.00 each"). Resin counts as a line only when it states
 * its volume or mass, and filament by its material or form, so tanks, build platforms, and printers are left out.
 */
export function shopifyOrder(vendor: OrderVendor, shop: RegExp): OrderParser {
  const brand = new RegExp(String.raw`^(?:${shop.source})\s+`, 'i')
  return {
    vendor,
    recognises: (lines) => lines.some((line) => shop.test(line)),
    parse: (lines) => {
      const titles = lines.flatMap((line, index) => (isTitle(line) ? [index] : []))
      const items = titles.flatMap((index, position): OrderLine[] => {
        const following: string[] = []
        for (const line of lines.slice(index + 1, titles[position + 1] ?? lines.length)) {
          if (TOTALS.test(line)) break
          following.push(line)
        }
        const title = stripQuantity(stripMoney(lines[index])).replace(EACH, ' ').trim()
        const separate = following[0] && !moneyIn(following[0]).length ? following[0] : undefined
        const split = separate ? -1 : title.indexOf(' - ')
        const product = (split < 0 ? title : title.slice(0, split)).replace(brand, '').trim()
        const variant = separate ?? (split < 0 ? '' : title.slice(split + 3))
        const quantity = quantityIn(lines[index]) ?? 1
        const prices = [lines[index], ...following].flatMap((line) =>
          moneyIn(line).flatMap((money) => (money.amount > 0 ? [{ ...money, each: EACH.test(line) }] : [])),
        )
        const last = prices.at(-1)
        const linePrice = last && Math.round((last.each ? last.amount * quantity : last.amount) * 100) / 100
        const material = consumableIn(product, variant)
        return material ? [{ product, ...material, quantity, ...(linePrice !== undefined && { linePrice }) }] : []
      })
      const currency = lines.flatMap((line) => moneyIn(line)).find((found) => found.currency)?.currency
      return { ...(currency && { currency }), lines: items }
    },
  }
}

/** A line that starts a product: a title with a quantity, which is not one of the order's totals. */
function isTitle(line: string) {
  return quantityIn(line) !== undefined && /\p{L}{2,}/u.test(stripQuantity(stripMoney(line))) && !TOTALS.test(line)
}

/** What a product line holds when it is resin or filament; the colour is the variant option that is not a size or form. */
function consumableIn(product: string, variant: string): Omit<OrderLine, 'product' | 'quantity'> | undefined {
  const options = variant.split(/\s+[/|]\s+|\s+-\s+|\s*\/\s*/).map((option) => option.trim())
  if (RESIN.test(product)) {
    const millilitres = millilitresIn(`${product} ${variant}`)
    const grams = millilitres ? undefined : gramsIn(`${product} ${variant}`)
    // Resin's colour option starts with a literal #, such as "1KG / #Grey"; any other option is a size or a printer.
    const colour = options
      .find((option) => option.startsWith('#'))
      ?.slice(1)
      .trim()
    if (!millilitres && !grams) return undefined
    return { kind: 'resin', ...(colour && { colour: { name: colour } }), ...(millilitres && { millilitres }), ...(grams && { grams }) }
  }
  const form = formIn(variant) ?? formIn(product)
  if (!form && !FILAMENT.test(product)) return undefined
  const colour = options.find((option) => /\p{L}/u.test(option) && !formIn(option) && !gramsIn(option))
  // A weight in the title ("PLA Basic 2KG") counts when the variant states none.
  const grams = gramsIn(variant) ?? gramsIn(product)
  return { kind: 'filament', ...(colour && { colour: { name: colour } }), ...(form && { form }), ...(grams && { grams }) }
}
