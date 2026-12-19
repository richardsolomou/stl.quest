import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Consumable } from './consumables'
import type { PublicPrintRequest } from './types'
import { namedRequestMaterial, requestMaterial, validateRequestMaterial } from './requestMaterial'

const grey: Consumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.2 }
const clear: Consumable = { id: 'clear', kind: 'resin', name: 'Clear', pricePerLitre: 300, densityGramsPerMl: 1.1 }
const pla: Consumable = { id: 'pla', kind: 'filament', name: 'PLA', pricePerKg: 18 }
const old: Consumable = { id: 'old', kind: 'resin', name: 'Old', pricePerLitre: 80, densityGramsPerMl: 1.1, archived: true }
const tank: Consumable = { id: 'tank', kind: 'part', name: 'Tank', printType: 'resin', price: 60, lifespan: 200, lifespanUnit: 'plates' }
const workspace = { consumables: [grey, clear, pla, old, tank] }

describe('request material', () => {
  it('is the material the request names', () => {
    expect(requestMaterial(workspace.consumables, 'resin', 'clear')).toBe(clear)
  })

  it('is the first active material of the print type when the request names none', () => {
    expect(requestMaterial(workspace.consumables, 'resin', undefined)).toBe(grey)
    expect(requestMaterial(workspace.consumables, 'filament', undefined)).toBe(pla)
  })

  it('falls back to the first active material when the one named is archived or of the other print type', () => {
    expect(requestMaterial(workspace.consumables, 'resin', 'old')).toBe(grey)
    expect(requestMaterial(workspace.consumables, 'resin', 'pla')).toBe(grey)
  })
})

describe('the material a request names', () => {
  it('is the stored material while it is of the print type, archived or not', () => {
    expect(namedRequestMaterial(workspace.consumables, 'resin', 'clear')).toBe(clear)
    expect(namedRequestMaterial(workspace.consumables, 'resin', 'old')).toBe(old)
  })

  it('is nothing once the printer changed print type, or when the request names none', () => {
    expect(namedRequestMaterial(workspace.consumables, 'filament', 'clear')).toBeUndefined()
    expect(namedRequestMaterial(workspace.consumables, undefined, 'clear')).toBeUndefined()
    expect(namedRequestMaterial(workspace.consumables, 'resin', 'tank')).toBeUndefined()
    expect(namedRequestMaterial(workspace.consumables, 'resin', undefined)).toBeUndefined()
  })
})

describe('validating a request material', () => {
  it('accepts an active material of the print type', () => {
    expect(validateRequestMaterial(workspace, 'resin', 'clear')).toEqual({ ok: true, material: clear })
  })

  it('accepts no material, which means the default', () => {
    expect(validateRequestMaterial(workspace, 'resin', null)).toEqual({ ok: true, material: undefined })
    expect(validateRequestMaterial(workspace, undefined, null)).toEqual({ ok: true, material: undefined })
  })

  it('refuses a material the workspace does not have', () => {
    expect(validateRequestMaterial(workspace, 'resin', 'elsewhere')).toEqual({ ok: false, reason: 'unknown' })
  })

  it('refuses a material of the other print type, or one for a request with no print type', () => {
    expect(validateRequestMaterial(workspace, 'resin', 'pla')).toEqual({ ok: false, reason: 'printType' })
    expect(validateRequestMaterial(workspace, undefined, 'grey')).toEqual({ ok: false, reason: 'printType' })
  })

  it('refuses a consumable that is not a resin or filament', () => {
    expect(validateRequestMaterial(workspace, 'resin', 'tank')).toEqual({ ok: false, reason: 'printType' })
  })

  it('refuses an archived material', () => {
    expect(validateRequestMaterial(workspace, 'resin', 'old')).toEqual({ ok: false, reason: 'archived' })
  })
})

describe('the public request', () => {
  it('names its material as an object, never the stored id field', () => {
    expectTypeOf<PublicPrintRequest>().not.toHaveProperty('materialId')
    expectTypeOf<PublicPrintRequest['material']>().toEqualTypeOf<{ id: string } | null>()
  })
})
