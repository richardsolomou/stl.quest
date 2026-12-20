import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NO_REFERENCES } from '../../../core/inventoryDeletion'
import { ReferenceSummary } from './ArchivedInventory'

describe('ReferenceSummary', () => {
  it('says how many prints go back to the default material when a material is deleted', () => {
    const html = renderToStaticMarkup(<ReferenceSummary references={{ ...NO_REFERENCES, materials: 2 }} loading={false} failed={false} />)

    expect(html).toContain('2 prints go back to the default material')
  })

  it('says a deleted printer’s quoting presets are archived, and a deleted preset’s estimates go with it', () => {
    const html = renderToStaticMarkup(
      <ReferenceSummary references={{ ...NO_REFERENCES, quotingPresets: 1, estimates: 3 }} loading={false} failed={false} />,
    )

    expect(html).toContain('1 quoting preset is archived and no longer names a printer')
    expect(html).toContain('3 slicer estimates are deleted')
  })
})
