import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { NO_REFERENCES } from '../../../core/inventoryDeletion'
import { ReferenceSummary } from './ArchivedInventory'

vi.mock('../../queries', () => ({ inventoryReferencesQuery: () => ({}) }))

describe('what names an archived item before it is deleted', () => {
  it('lists the online store products that print in their print type’s default material instead', () => {
    const html = renderToStaticMarkup(
      createElement(ReferenceSummary, { references: { ...NO_REFERENCES, requests: 1, storeProducts: 2 }, loading: false, failed: false }),
    )

    expect(html).toContain('2 online store products print in their print type’s default material instead')
  })
})
