import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NO_REFERENCES } from '../../../core/inventoryDeletion'
import { ReferenceSummary } from './ArchivedInventory'

describe('ReferenceSummary', () => {
  it('says how many prints go back to the default material when a material is deleted', () => {
    const html = renderToStaticMarkup(<ReferenceSummary references={{ ...NO_REFERENCES, materials: 2 }} loading={false} failed={false} />)

    expect(html).toContain('2 prints go back to the default material')
  })
})
