import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StoreProductsNotice } from './RequestStoreProducts'

describe('StoreProductsNotice', () => {
  it('says how many online store products lose their model, and nothing when none do', () => {
    expect(renderToStaticMarkup(<StoreProductsNotice count={2} />)).toContain('2 online store products lose their model.')
    expect(renderToStaticMarkup(<StoreProductsNotice count={1} />)).toContain('1 online store product loses its model.')
    expect(renderToStaticMarkup(<StoreProductsNotice count={0} />)).toBe('')
  })
})
