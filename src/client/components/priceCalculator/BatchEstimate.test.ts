import { describe, expect, it } from 'vitest'
import type { Consumable } from '../../../core/consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../../../core/priceCalculator'
import type { PublicPrintRequest } from '../../../core/types'
import { priceLines } from './BatchEstimate'

const grey: Consumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.2 }
const clear: Consumable = { id: 'clear', kind: 'resin', name: 'Clear', pricePerLitre: 300, densityGramsPerMl: 1.1 }
const request = {
  id: 'request-id',
  name: 'Bust',
  quantity: 1,
  printType: 'resin',
  material: null,
  estimatedMaterialOverride: 100,
  estimatedPrintMinutesOverride: 60,
} as PublicPrintRequest

function cost(material: PublicPrintRequest['material']) {
  return priceLines([{ ...request, material }], DEFAULT_PRICE_CALCULATOR_SETTINGS, [], [], [grey, clear], []).priced[0]?.cost
}

describe('batch estimate', () => {
  it('prices each print in the material it names', () => {
    expect(cost(null)).toBeDefined()
    expect(cost({ id: 'clear' })).toBeGreaterThan(cost(null)!)
  })
})
