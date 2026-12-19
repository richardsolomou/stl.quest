import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Consumable } from '../../core/consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../../core/priceCalculator'
import type { PublicPrintRequest } from '../../core/types'
import { equipmentQuery, priceCalculatorSettingsQuery, printersQuery } from '../queries'
import { RequestCostEstimate } from './RequestCostEstimate'

const grey: Consumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.2 }
const clear: Consumable = { id: 'clear', kind: 'resin', name: 'Clear', pricePerLitre: 300, densityGramsPerMl: 1.1 }

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <span>{children}</span> }))
vi.mock('../workspace', () => ({ useWorkspaceSlug: () => 'home' }))
vi.mock('../inventory', () => ({ usePricedConsumables: () => [grey, clear] }))

const request = {
  id: 'request-id',
  name: 'Bust',
  quantity: 1,
  printType: 'resin',
  material: null,
  estimatedMaterialOverride: 100,
  estimatedPrintMinutesOverride: 60,
} as PublicPrintRequest

function estimate(material: PublicPrintRequest['material']) {
  const queryClient = new QueryClient()
  queryClient.setQueryData(priceCalculatorSettingsQuery('home').queryKey, {
    saved: true,
    settings: DEFAULT_PRICE_CALCULATOR_SETTINGS,
  } as never)
  queryClient.setQueryData(printersQuery('home').queryKey, { profiles: [], runs: [] } as never)
  queryClient.setQueryData(equipmentQuery('home').queryKey, { equipment: [] } as never)
  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <RequestCostEstimate request={{ ...request, material }} />
    </QueryClientProvider>,
  )
  return /<strong[^>]*>([^<]+)<\/strong>/.exec(html)?.[1]
}

describe('RequestCostEstimate', () => {
  it('costs the print in the material it names', () => {
    expect(estimate(null)).toBeDefined()
    expect(estimate({ id: 'clear' })).toBeDefined()
    expect(estimate({ id: 'clear' })).not.toBe(estimate(null))
  })
})
