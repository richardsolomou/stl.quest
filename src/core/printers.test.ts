import { describe, expect, it } from 'vitest'
import { messagesFor } from './i18n'
import type { PrinterProfile } from './types'
import {
  automaticallyAssignedPrinter,
  newPrinterProfile,
  nextPrinterPrintType,
  normalizePrinterProfile,
  printerProfileChanges,
  printerProfileFromPreset,
  printerProfilesValidationError,
  printerValidationError,
  uniquePrinterName,
} from './printers'
import { PRINTER_PRESETS } from './printerPresets'

const small: PrinterProfile = {
  id: 'small',
  name: 'Small',
  printType: 'resin',
  widthMm: 100,
  depthMm: 100,
}
const large: PrinterProfile = { ...small, id: 'large', name: 'Large', widthMm: 200, depthMm: 200, heightMm: 250 }

describe('printer profiles', () => {
  it('alternates the suggested custom printer technology', () => {
    expect(nextPrinterPrintType([small])).toBe('filament')
  })

  it('creates a minimal custom printer', () => {
    expect(newPrinterProfile('custom', 'resin')).toEqual({ id: 'custom', name: '', printType: 'resin' })
  })

  it('copies preset identity and dimensions into a profile', () => {
    expect(printerProfileFromPreset('printer', PRINTER_PRESETS[0])).toMatchObject({ id: 'printer', presetId: PRINTER_PRESETS[0].id })
  })

  it('keeps a printer name no active printer has', () => {
    expect(uniquePrinterName('Medium', [small, large])).toBe('Medium')
  })

  it('numbers a printer name an active printer already has', () => {
    expect(uniquePrinterName('Small', [small, { ...large, name: 'small · 2' }])).toBe('Small · 3')
  })

  it('reuses the name of an archived printer', () => {
    expect(uniquePrinterName('Small', [{ ...small, archived: true }])).toBe('Small')
  })

  it('rejects printer names that only differ by case', () => {
    expect(printerProfilesValidationError([small, { ...large, name: 'small' }], messagesFor('en'))).toBe('Printer names must be unique.')
  })

  it('checks only the printer being stored, so names other printers already share do not block it', () => {
    const twins = [small, { ...large, name: 'Twin' }, { ...large, id: 'twin-2', name: 'Twin' }]

    expect(printerValidationError({ ...small, name: 'Renamed' }, twins, messagesFor('en'))).toBe('')
  })

  it('lets an archived printer keep a name an active one now has', () => {
    expect(printerValidationError({ ...large, name: small.name, archived: true }, [small], messagesFor('en'))).toBe('')
  })

  it('summarizes printer configuration changes', () => {
    expect(
      printerProfileChanges(
        [small, large],
        [
          { ...small, name: 'Renamed' },
          { ...large, id: 'new' },
        ],
      ),
    ).toEqual({
      added_count: 1,
      updated_count: 1,
      removed_count: 1,
    })
  })

  it('preserves the preset used for printer imagery', () => {
    expect(
      normalizePrinterProfile({
        id: 'mars-2',
        presetId: 'resin-elegoo-mars-2',
        name: 'Elegoo Mars 2',
        printType: 'resin',
      }).presetId,
    ).toBe('resin-elegoo-mars-2')
  })

  it('preserves build plate dimensions for workload balancing', () => {
    expect(normalizePrinterProfile({ ...large }).widthMm).toBe(200)
  })

  it("takes a catalogue printer's build volume from its model over stored dimensions", () => {
    expect(
      normalizePrinterProfile({ id: 'mars-2', presetId: 'resin-elegoo-mars-2', name: 'Mars', widthMm: 300, depthMm: 300, heightMm: 300 })
        .widthMm,
    ).toBe(82.62)
  })

  it("takes a catalogue printer's print type from its model over a stored one", () => {
    expect(normalizePrinterProfile({ id: 'anker-m5', presetId: 'filament-anker-m5', name: 'M5', printType: 'resin' }).printType).toBe(
      'filament',
    )
  })

  it('keeps a pinned rate only on a filament printer and within its limits', () => {
    const printer = { id: 'x1', name: 'X1', printType: 'filament' as const }

    expect(normalizePrinterProfile({ ...printer, pinnedGramsPerHour: 95.5 }).pinnedGramsPerHour).toBe(95.5)
    expect(normalizePrinterProfile({ ...printer, pinnedGramsPerHour: 0 }).pinnedGramsPerHour).toBeUndefined()
    expect(normalizePrinterProfile({ ...printer, pinnedGramsPerHour: 5_000 }).pinnedGramsPerHour).toBeUndefined()
    expect(normalizePrinterProfile({ ...printer, printType: 'resin', pinnedGramsPerHour: 95 }).pinnedGramsPerHour).toBeUndefined()
  })

  it("keeps a slicer for the printer's print type", () => {
    expect(normalizePrinterProfile({ id: 'x1', name: 'X1', printType: 'filament', slicer: 'orcaslicer' }).slicer).toBe('orcaslicer')
  })

  it('drops a slicer for another print type', () => {
    expect(normalizePrinterProfile({ id: 'mars', name: 'Mars', printType: 'resin', slicer: 'orcaslicer' }).slicer).toBeUndefined()
  })

  it('recovers missing dimensions from a saved preset', () => {
    expect(normalizePrinterProfile({ id: 'mars-2', presetId: 'resin-elegoo-mars-2', name: 'Elegoo Mars 2' }).widthMm).toBe(82.62)
  })

  it('recovers a missing print type from a saved filament preset', () => {
    expect(normalizePrinterProfile({ id: 'anker-m5', presetId: 'filament-anker-m5', name: 'Anker M5' }).printType).toBe('filament')
  })

  it('recovers a dropped preset ID from the predefined printer name', () => {
    expect(
      normalizePrinterProfile({
        id: 'mars-2',
        name: 'Elegoo Mars 2',
        printType: 'resin',
        widthMm: 100,
        depthMm: 100,
      }).presetId,
    ).toBe('resin-elegoo-mars-2')
  })

  it('recovers a missing print type from a name-inferred filament preset', () => {
    expect(normalizePrinterProfile({ id: 'anker-m5', name: 'Anker M5' }).printType).toBe('filament')
  })

  it('keeps what a printer cost, how long it lasts, and its add-ons', () => {
    const wear = { purchasePrice: 2500, lifespanHours: 10_000, addOnPresetIds: ['accessory-heygears-pulsing-release-module'] }
    expect(normalizePrinterProfile({ ...small, ...wear })).toMatchObject(wear)
  })

  it('keeps the printing power of a printer without a catalogue model', () => {
    expect(normalizePrinterProfile({ id: 'own', name: 'Workshop rig', printType: 'filament', powerWatts: 320 }).powerWatts).toBe(320)
  })

  it('drops printing power from a catalogue printer, whose model sets it', () => {
    expect(normalizePrinterProfile({ id: 'mars-2', presetId: 'resin-elegoo-mars-2', name: 'Mars', powerWatts: 320 })).not.toHaveProperty(
      'powerWatts',
    )
  })

  it('drops an empty add-on list', () => {
    expect(normalizePrinterProfile({ ...small, addOnPresetIds: [] })).not.toHaveProperty('addOnPresetIds')
  })

  it('assigns a model only to printers whose build volume can contain it', () => {
    expect(automaticallyAssignedPrinter([small, large], [], 'resin', undefined, { widthMm: 150, depthMm: 80, heightMm: 120 })?.id).toBe(
      large.id,
    )
  })

  it('allows rotating a model on the build plate', () => {
    const rotated = { ...small, widthMm: 80, depthMm: 120, heightMm: 150 }

    expect(automaticallyAssignedPrinter([rotated], [], 'resin', undefined, { widthMm: 110, depthMm: 70, heightMm: 100 })?.id).toBe(
      rotated.id,
    )
  })

  it('does not assign work to archived printers', () => {
    expect(automaticallyAssignedPrinter([{ ...small, archived: true }], [], 'resin')).toBeUndefined()
  })

  it('leaves oversized models unassigned', () => {
    expect(
      automaticallyAssignedPrinter([small, large], [], 'resin', undefined, { widthMm: 300, depthMm: 250, heightMm: 200 }),
    ).toBeUndefined()
  })

  it('assigns equal copy counts to the printer with more build plate capacity', () => {
    const requests = [
      { id: 'small-work', printerId: small.id, counts: { todo: 1, in_progress: 0, post_processing: 0, done: 0 } },
      { id: 'large-work', printerId: large.id, counts: { todo: 1, in_progress: 0, post_processing: 0, done: 0 } },
    ]

    expect(automaticallyAssignedPrinter([small, large], requests, 'resin')?.id).toBe(large.id)
  })

  it('ignores completed copies when choosing a printer', () => {
    const requests = [{ id: 'finished', printerId: small.id, counts: { todo: 0, in_progress: 0, post_processing: 0, done: 50 } }]

    expect(automaticallyAssignedPrinter([small, large], requests, 'resin')?.id).toBe(small.id)
  })

  it('uses average known capacity for custom printers', () => {
    const custom = { ...small, id: 'custom', name: 'Custom', widthMm: undefined, depthMm: undefined }
    const requests = [{ id: 'custom-work', printerId: custom.id, counts: { todo: 2, in_progress: 0, post_processing: 0, done: 0 } }]

    expect(automaticallyAssignedPrinter([small, large, custom], requests, 'resin')?.id).toBe(small.id)
  })
})
