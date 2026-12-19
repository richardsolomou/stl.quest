import { describe, expect, it } from 'vitest'
import type { Consumable } from './consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, priceRequest, roundQuote } from './priceCalculator'
import { quotePrint } from './printQuote'

const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'EUR' as const, markupPercent: 25 }
const library: Consumable[] = [
  { id: 'black', kind: 'filament', name: 'PLA Black', pricePerKg: 20 },
  { id: 'silk', kind: 'filament', name: 'PLA Silk', pricePerKg: 45 },
]
const estimate = { material: 40, materialUnit: 'g' as const, minutes: 120 }

describe('quotePrint', () => {
  it('prices a print as the request estimate does, rounded as the calculator shows it', () => {
    const quote = quotePrint({ rates, consumables: library }, { printType: 'filament', estimate, quantity: 3, materialId: 'silk' })
    const estimated = roundQuote(
      priceRequest({ rates, consumables: library }, { ...estimate, printType: 'filament', quantity: 3, materialId: 'silk' })!.result,
      'EUR',
    )

    expect(quote).toMatchObject({
      currency: 'EUR',
      quantity: 3,
      material: { id: 'silk' },
      estimate: { material: 40, materialUnit: 'g', printMinutes: 120 },
      total: { cost: estimated.estimatedCost, price: estimated.suggestedPrice },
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
