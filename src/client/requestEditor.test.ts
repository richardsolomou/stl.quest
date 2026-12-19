import { describe, expect, it } from 'vitest'
import type { FilamentConsumable, ResinConsumable } from '../core/consumables'
import type { PublicPrintRequest } from '../core/types'
import {
  requestChangedFields,
  requestEditorDirty,
  requestEditorValues,
  requestMaterialOptions,
  requestUpdateData,
  stagedModelIncomplete,
  stagedModelState,
} from './requestEditor'

const request = {
  id: 'request-id',
  name: 'Model',
  quantity: 2,
  notes: 'note',
  sourceUrl: 'https://example.com/model',
  printType: 'resin',
  printer: { id: 'printer-id', name: 'Printer', printType: 'resin' },
  material: null,
  canEdit: true,
} as PublicPrintRequest

describe('request editor', () => {
  it('derives editable values from a request', () => {
    expect(requestEditorValues(request)).toEqual({
      name: 'Model',
      quantity: '2',
      notes: 'note',
      sourceUrl: 'https://example.com/model',
      printType: 'resin',
      printerId: 'printer-id',
      materialId: '',
      estimatedMaterial: '',
      estimatedMinutes: '',
    })
  })

  it('detects changed values only for editable requests', () => {
    const values = { ...requestEditorValues(request), quantity: '3' }

    expect(requestEditorDirty(request, values)).toBe(true)
    expect(requestEditorDirty({ ...request, canEdit: false }, values)).toBe(false)
  })

  it('treats a new material choice as an unsaved change', () => {
    expect(requestEditorDirty(request, { ...requestEditorValues(request), materialId: 'grey' })).toBe(true)
    expect(requestEditorDirty({ ...request, material: { id: 'grey' } }, { ...requestEditorValues(request), materialId: 'grey' })).toBe(
      false,
    )
  })

  it('treats a staged model as an unsaved change', () => {
    const values = requestEditorValues(request)

    expect(requestEditorDirty(request, values, { cleared: true })).toBe(true)
    expect(requestEditorDirty(request, values, { cleared: false, file: {} as File })).toBe(true)
  })

  it('reports only changed field names for telemetry', () => {
    const values = { ...requestEditorValues(request), quantity: '3', notes: 'new note', printerId: '' }

    expect(requestChangedFields(request, values)).toEqual(['quantity', 'notes', 'printer'])
  })

  it('builds an administrator update for an explicitly selected printer', () => {
    const values = { ...requestEditorValues(request), name: ' Model 2 ', quantity: '2.6', notes: ' note 2 ' }

    expect(requestUpdateData('workspace', request, values, true)).toEqual({
      workspaceSlug: 'workspace',
      id: 'request-id',
      name: 'Model 2',
      quantity: 3,
      notes: 'note 2',
      sourceUrl: 'https://example.com/model',
      requestedPrintType: undefined,
      printerId: 'printer-id',
    })
  })

  it('sends requester print type changes without printer controls', () => {
    const values = { ...requestEditorValues(request), printType: 'filament' as const, printerId: '' }

    expect(requestUpdateData('workspace', request, values, false)).toMatchObject({
      requestedPrintType: 'filament',
      printerId: undefined,
    })
  })

  it('sends an administrator’s material change, and none to go back to the default', () => {
    const chosen = { ...requestEditorValues(request), materialId: 'clear' }
    const reset = requestEditorValues({ ...request, material: { id: 'clear' } })

    expect(requestUpdateData('workspace', request, chosen, true)).toMatchObject({ materialId: 'clear' })
    expect(requestUpdateData('workspace', { ...request, material: { id: 'clear' } }, { ...reset, materialId: '' }, true)).toMatchObject({
      materialId: null,
    })
    expect(requestChangedFields(request, chosen)).toEqual(['material'])
  })

  it('leaves the material alone when it did not change, or for a requester', () => {
    const values = { ...requestEditorValues(request), materialId: 'clear' }

    expect(requestUpdateData('workspace', request, requestEditorValues(request), true)).not.toHaveProperty('materialId')
    expect(requestUpdateData('workspace', request, values, false)).not.toHaveProperty('materialId')
  })

  it('rejects an update without a print type', () => {
    const values = { ...requestEditorValues(request), printType: '' as const }

    expect(requestUpdateData('workspace', request, values, false)).toBeUndefined()
  })
})

describe('stagedModelState', () => {
  it.each([
    ['the stored model', { hasFile: true }, { cleared: false }, 'stored'],
    ['the picked file', { hasFile: true }, { cleared: true, file: {} as File }, 'staged'],
    ['nothing once the stored model is cleared', { hasFile: true }, { cleared: true }, 'empty'],
    ['nothing for a print saved from a link', { hasFile: false }, { cleared: false }, 'empty'],
  ])('shows %s', (_name, target, staged, expected) => {
    expect(stagedModelState(target, staged)).toBe(expected)
  })
})

describe('stagedModelIncomplete', () => {
  it('blocks saving a print whose model was cleared without a replacement', () => {
    expect(stagedModelIncomplete({ hasFile: true }, { cleared: true })).toBe(true)
  })

  it.each([
    ['a replacement is picked', { hasFile: true }, { cleared: true, file: {} as File }],
    ['the stored model is kept', { hasFile: true }, { cleared: false }],
    ['the print never had a model', { hasFile: false }, { cleared: true }],
  ])('allows saving when %s', (_name, target, staged) => {
    expect(stagedModelIncomplete(target, staged)).toBe(false)
  })
})

describe('requestMaterialOptions', () => {
  const grey: ResinConsumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 }
  const old: ResinConsumable = { ...grey, id: 'old', name: 'Old', archived: true }
  const pla: FilamentConsumable = { id: 'pla', kind: 'filament', name: 'PLA', pricePerKg: 20 }

  it('offers the default first, then each active material of the print type', () => {
    expect(requestMaterialOptions([grey, pla, old], 'resin', '')).toEqual([{ material: grey }, { id: 'grey', material: grey }])
  })

  it('keeps an archived choice so it shows, after the active ones', () => {
    expect(requestMaterialOptions([grey, old], 'resin', 'old')).toEqual([
      { material: grey },
      { id: 'grey', material: grey },
      { id: 'old', material: old },
    ])
  })

  it('still offers the default when the archived choice was the last material, so it can be cleared', () => {
    expect(requestMaterialOptions([old, pla], 'resin', 'old')).toEqual([{ material: undefined }, { id: 'old', material: old }])
  })

  it('offers nothing when the print type has no material to pick or clear', () => {
    expect(requestMaterialOptions([old, pla], 'resin', '')).toEqual([])
    expect(requestMaterialOptions([pla], 'resin', 'pla')).toEqual([])
  })
})
