import { describe, expect, it } from 'vitest'
import { messagesFor } from '../../../core/i18n'
import { chosenMaterialFallback } from './OnlineStoresPane'

const copy = messagesFor('en').settings.onlineStores.productDialog

describe('chosenMaterialFallback', () => {
  it('reads loading only while the materials load, and says they did not load once loading fails', () => {
    expect([
      chosenMaterialFallback(copy, undefined, false),
      chosenMaterialFallback(copy, undefined, true),
      chosenMaterialFallback(copy, [], false),
    ]).toEqual(['Loading materials…', 'Material not loaded', 'Material no longer in use'])
  })
})
