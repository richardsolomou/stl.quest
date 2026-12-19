import { describe, expect, it } from 'vitest'
import type { Consumable, FilamentConsumable } from './consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, priceRequest, roundQuote } from './priceCalculator'
import { automaticPrintEstimate } from './printEstimates'
import {
  DEFAULT_REQUEST_FORM_SETTINGS,
  quotePublicRequest,
  requestFormMaterials,
  requestFormPath,
  storedRequestFormSettings,
  validRequestFormSettings,
  type QuoteInput,
} from './requestForm'

const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'GBP' as const }
const pla: FilamentConsumable = {
  id: 'pla',
  kind: 'filament',
  name: 'PLA · Black',
  colour: { name: 'Black', hex: '#000000' },
  pricePerKg: 20,
}
const petg: FilamentConsumable = { id: 'petg', kind: 'filament', name: 'PETG', pricePerKg: 80 }
const consumables: Consumable[] = [
  pla,
  petg,
  { id: 'old', kind: 'filament', name: 'Old', pricePerKg: 1, archived: true },
  { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.2 },
  { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 10 },
]
const workspace = { rates, consumables, equipment: [], form: DEFAULT_REQUEST_FORM_SETTINGS }
const cube: QuoteInput = {
  printType: 'filament',
  quantity: 1,
  geometry: { volumeMm3: 20 ** 3, surfaceAreaMm2: 6 * 20 ** 2, heightMm: 20 },
}

describe('public request form quote', () => {
  it('prices a copy as the request estimate prices an unassigned print in the default material', () => {
    const estimate = automaticPrintEstimate(
      { printType: 'filament', modelVolumeMm3: 8_000, modelSurfaceAreaMm2: 2_400, modelHeightMm: 20 },
      rates,
    )!
    const expected = roundQuote(priceRequest({ rates, consumables }, { ...estimate, printType: 'filament', quantity: 1 })!.result, 'GBP')

    expect(quotePublicRequest(workspace, cube)).toEqual({
      currency: 'GBP',
      perCopy: expected.suggestedPrice,
      total: expected.suggestedPrice,
      minimumApplied: false,
    })
  })

  it('prices the material the requester chose', () => {
    const cheap = quotePublicRequest(workspace, cube)!
    const dear = quotePublicRequest(workspace, { ...cube, materialId: 'petg' })!

    expect(dear.perCopy).toBeGreaterThan(cheap.perCopy)
  })

  it('falls back to the default material for one the workspace archived or never offered', () => {
    const offered = quotePublicRequest(workspace, cube)
    expect(quotePublicRequest(workspace, { ...cube, materialId: 'old' })).toEqual(offered)
    expect(quotePublicRequest(workspace, { ...cube, materialId: 'grey' })).toEqual(offered)
  })

  it('multiplies the copy price by the quantity for the total', () => {
    const one = quotePublicRequest(workspace, cube)!
    const three = quotePublicRequest(workspace, { ...cube, quantity: 3 })!

    expect(three.perCopy).toBe(one.perCopy)
    expect(three.total).toBeCloseTo(one.perCopy * 3, 10)
  })

  it('rounds each copy up to the workspace step', () => {
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, priceRoundingStep: 5 } }, { ...cube, quantity: 2 })!

    expect(quote.perCopy).toBe(5)
    expect(quote.total).toBe(10)
  })

  it('keeps a price already on the step', () => {
    const exact = quotePublicRequest(workspace, cube)!.perCopy
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, priceRoundingStep: exact } }, cube)!

    expect(quote.perCopy).toBe(exact)
  })

  it('raises a small order to the minimum order price', () => {
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, minimumOrderPrice: 25 } }, cube)!

    expect(quote.total).toBe(25)
    expect(quote.minimumApplied).toBe(true)
  })

  it('leaves an order above the minimum alone', () => {
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, minimumOrderPrice: 0.01 } }, { ...cube, quantity: 50 })!

    expect(quote.minimumApplied).toBe(false)
    expect(quote.total).toBeCloseTo(quote.perCopy * 50, 10)
  })

  it('prices nothing for a model with no volume', () => {
    expect(quotePublicRequest(workspace, { ...cube, geometry: { volumeMm3: 0 } })).toBeUndefined()
  })

  it('prices resin by height as well as volume', () => {
    const short = quotePublicRequest(workspace, { ...cube, printType: 'resin', geometry: { volumeMm3: 8_000, heightMm: 10 } })!
    const tall = quotePublicRequest(workspace, { ...cube, printType: 'resin', geometry: { volumeMm3: 8_000, heightMm: 100 } })!

    expect(tall.perCopy).toBeGreaterThan(short.perCopy)
  })
})

describe('public request form materials', () => {
  it('offers active materials of the print types the workspace prints, with no prices', () => {
    expect(requestFormMaterials(consumables, ['filament'])).toEqual([
      { id: 'pla', printType: 'filament', name: 'PLA · Black', colourHex: '#000000' },
      { id: 'petg', printType: 'filament', name: 'PETG' },
    ])
  })
})

describe('public request form settings', () => {
  it('starts closed and without prices', () => {
    expect(storedRequestFormSettings(undefined)).toEqual({ ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: false, showPrices: false })
  })

  it('keeps what the workspace stored', () => {
    expect(storedRequestFormSettings({ enabled: true, minimumOrderPrice: 10 })).toMatchObject({ enabled: true, minimumOrderPrice: 10 })
  })

  it('links the form under the workspace slug', () => {
    expect(requestFormPath('print-club')).toBe('/r/print-club')
  })
})

describe('public request form settings limits', () => {
  it('accepts the defaults and amounts within their limits', () => {
    expect(validRequestFormSettings(DEFAULT_REQUEST_FORM_SETTINGS)).toBe(true)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, minimumOrderPrice: 15, priceRoundingStep: 0.5 })).toBe(true)
  })

  it('refuses negative amounts and a note past its length', () => {
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, minimumOrderPrice: -1 })).toBe(false)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, priceRoundingStep: Number.NaN })).toBe(false)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, priceNote: 'x'.repeat(201) })).toBe(false)
  })
})
