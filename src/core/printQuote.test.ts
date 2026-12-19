import { describe, expect, it } from 'vitest'
import type { Consumable } from './consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS } from './priceCalculator'
import { quotePrint } from './printQuote'

const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'EUR' as const, markupPercent: 25 }
const library: Consumable[] = [
  { id: 'black', kind: 'filament', name: 'PLA Black', pricePerKg: 20 },
  { id: 'silk', kind: 'filament', name: 'PLA Silk', pricePerKg: 45 },
]
const estimate = { material: 40, materialUnit: 'g' as const, minutes: 120 }

describe('quotePrint', () => {
  it('prices each copy in its material with waste and failures, marked up, and rounded as the calculator shows it', () => {
    const quote = quotePrint({ rates, consumables: library }, { printType: 'filament', estimate, quantity: 3, materialId: 'silk' })

    // 40 g with 25% supports and waste is 50 g of PLA Silk at 45 a kg: 2.25, and 2.475 with 10% for failures. A 25%
    // markup makes it 3.09; the calculator shows a cost to the cent and a price to ten cents.
    expect(quote).toEqual({
      currency: 'EUR',
      printType: 'filament',
      quantity: 3,
      printer: null,
      material: { id: 'silk' },
      estimate: { material: 40, materialUnit: 'g', printMinutes: 120 },
      perCopy: { cost: 2.48, price: 3.1 },
      total: { cost: 7.44, price: 9.3 },
    })
  })

  it('prices one copy apart from the order', () => {
    const one = quotePrint({ rates, consumables: library }, { printType: 'filament', estimate, quantity: 1 })
    const three = quotePrint({ rates, consumables: library }, { printType: 'filament', estimate, quantity: 3 })

    expect(three?.perCopy).toEqual(one?.total)
    expect(three!.total.price).toBeGreaterThan(one!.total.price)
  })

  it('names the first material of the print type when none is chosen, and none when the library has none of it', () => {
    expect(quotePrint({ rates, consumables: library }, { printType: 'filament', estimate, quantity: 1 })?.material).toEqual({ id: 'black' })
    expect(
      quotePrint({ rates, consumables: library }, { printType: 'resin', estimate: { ...estimate, materialUnit: 'ml' }, quantity: 1 })
        ?.material,
    ).toBeNull()
  })

  it('names the printer it is priced on, and none without one', () => {
    const printer = { id: 'mk4', printType: 'filament' as const, purchasePrice: 900, lifespanHours: 2000, powerWatts: 150 }
    const on = quotePrint({ rates, consumables: library, printer }, { printType: 'filament', estimate, quantity: 1 })
    const off = quotePrint({ rates, consumables: library }, { printType: 'filament', estimate, quantity: 1 })

    expect([on?.printer, off?.printer]).toEqual([{ id: 'mk4' }, null])
    expect(on!.total.cost).toBeGreaterThan(off!.total.cost)
  })

  it('prices nothing while the estimate lacks its material or time', () => {
    expect(
      quotePrint({ rates, consumables: library }, { printType: 'filament', estimate: { materialUnit: 'g', minutes: 60 }, quantity: 1 }),
    ).toBeUndefined()
    expect(
      quotePrint({ rates, consumables: library }, { printType: 'filament', estimate: { materialUnit: 'g', material: 10 }, quantity: 1 }),
    ).toBeUndefined()
  })
})
