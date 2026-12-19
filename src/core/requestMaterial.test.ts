import { describe, expect, it } from 'vitest'
import type { Consumable } from './consumables'
import { requestMaterial, validateRequestMaterial } from './requestMaterial'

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
