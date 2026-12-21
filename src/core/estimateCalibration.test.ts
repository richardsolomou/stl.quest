import { describe, expect, it } from 'vitest'
import {
  calibrateEstimates,
  calibratedPrintEstimate,
  calibrationReport,
  estimateError,
  heldOutEstimateError,
  heldOutPrintErrors,
  pinnedRateEntry,
  recordedPrints,
  type CalibrationPrinter,
  type PrintGeometry,
  type RecordedPrint,
  type RecordedPlateItem,
  summarizedError,
} from './estimateCalibration'
import type { PlateItem, PlateRecording } from './plates'
import { automaticPrintEstimate, DEFAULT_MATERIAL_ESTIMATE_SETTINGS, modelMaterial } from './printEstimates'

const settings = DEFAULT_MATERIAL_ESTIMATE_SETTINGS
const fast: CalibrationPrinter = { id: 'fast', printType: 'filament' }
const slow: CalibrationPrinter = { id: 'slow', printType: 'filament' }
const resinPrinter: CalibrationPrinter = { id: 'resin', printType: 'resin' }

/** Flat square parts 10 mm tall and 100 to 320 mm across, big enough that extruding, not cooling layers, sets their time. */
const models: Record<string, PrintGeometry> = Object.fromEntries(
  Array.from({ length: 12 }, (_, index) => {
    const side = 100 + 20 * index
    const height = 10
    return [
      `model-${index}`,
      { modelVolumeMm3: side * side * height, modelSurfaceAreaMm2: 2 * side * side + 4 * side * height, modelHeightMm: height },
    ]
  }),
)
/** A recorded plate's prints as the repository reads them, each beside the plate's run time and its model's geometry. */
function plate(
  items: PlateItem[],
  recording: Partial<Pick<PlateRecording, 'method' | 'unit' | 'otherAmount'>> = {},
  printerId?: string,
): RecordedPlateItem[] {
  const plateMinutes = items.reduce((total, { minutes = 0 }) => total + minutes, 0)
  return items.map((item) => ({
    plateMinutes,
    printerId,
    method: 'measured',
    unit: 'g',
    otherAmount: 0,
    modelRevision: 0,
    modelRevisionVerified: true,
    ...recording,
    ...item,
    ...models[item.requestId],
  }))
}

/**
 * What a printer that lays down `gramsPerHour` records for a model sliced with `wastePercent` on top of its shell and
 * infill: one print per plate, as the slicer reports it.
 */
function slicedOn(printerId: string, gramsPerHour: number, wastePercent: number, count: number, copies = 1) {
  return Array.from({ length: count }, (_, index) => {
    const requestId = `model-${index % 12}`
    const grams = modelMaterial({ ...models[requestId], printType: 'filament' }, settings)! * (1 + wastePercent / 100) * copies
    return plate([{ requestId, copies, amount: grams, minutes: (grams / gramsPerHour) * 60 }], {}, printerId)
  }).flat()
}

describe('recorded prints', () => {
  it('takes each print a slicer file measured, per copy', () => {
    const [print] = recordedPrints(slicedOn('fast', 120, 10, 1, 4))

    expect(print).toMatchObject({ printerId: 'fast', printType: 'filament', ...models['model-0'] })
    const single = recordedPrints(slicedOn('fast', 120, 10, 1, 1))[0]
    expect(print.amount).toBeCloseTo(single.amount)
    expect(print.minutes).toBeCloseTo(single.minutes)
  })

  it('takes the only print on a plate of typed totals, which had the whole plate', () => {
    const typed = plate([{ requestId: 'model-1', copies: 1, amount: 30, minutes: 50 }], { method: 'volume' })

    expect(recordedPrints(typed)).toHaveLength(1)
  })

  it('ignores prints whose share of a plate was split by estimate, volume, or copies rather than measured', () => {
    const shared = (method: PlateRecording['method']) =>
      plate(
        [
          { requestId: 'model-1', copies: 1, amount: 30, minutes: 50 },
          { requestId: 'model-2', copies: 1, amount: 40, minutes: 60 },
        ],
        { method },
      )
    const withOthers = plate([{ requestId: 'model-1', copies: 1, amount: 30, minutes: 50 }], { method: 'estimate', otherAmount: 10 })

    expect(recordedPrints([...shared('estimate'), ...shared('volume'), ...shared('even'), ...withOthers])).toEqual([])
  })

  it('ignores the last print left on a split plate after the others were deleted, which kept only its share', () => {
    const [survivor] = plate(
      [
        { requestId: 'model-1', copies: 1, amount: 30, minutes: 50 },
        { requestId: 'model-2', copies: 1, amount: 40, minutes: 60 },
      ],
      { method: 'volume' },
    )

    expect(recordedPrints([survivor])).toEqual([])
  })

  it('ignores prints with no amount or time', () => {
    const untimed = plate([{ requestId: 'model-1', copies: 1, amount: 30, minutes: 0 }])
    const empty = plate([{ requestId: 'model-1', copies: 1, amount: 0 }])

    expect(recordedPrints([...untimed, ...empty])).toEqual([])
  })

  it('reads a resin plate as resin', () => {
    const resin = plate([{ requestId: 'model-1', copies: 1, amount: 12, minutes: 90 }], { unit: 'ml' }, 'resin')

    expect(recordedPrints(resin)[0]).toMatchObject({ printType: 'resin', amount: 12 })
  })
})

describe('calibrating estimates', () => {
  it('fits a printer with five recorded prints to the grams per hour it laid down', () => {
    const calibration = calibrateEstimates(recordedPrints(slicedOn('fast', 120, 10, 5)), [fast], settings)

    expect(calibration.printers.fast).toMatchObject({ source: 'calibrated', prints: 5 })
    expect(calibration.printers.fast.gramsPerHour).toBeCloseTo(120)
  })

  it('keeps the default curve for a printer with fewer than five recorded prints, counting them', () => {
    const calibration = calibrateEstimates(recordedPrints(slicedOn('slow', 25, 10, 4)), [slow], settings)

    expect(calibration.printers.slow).toEqual({ source: 'default', prints: 4 })
  })

  it('lets a pinned rate win over the fitted one', () => {
    const calibration = calibrateEstimates(recordedPrints(slicedOn('fast', 120, 10, 8)), [{ ...fast, pinnedGramsPerHour: 60 }], settings)

    expect(calibration.printers.fast).toEqual({ source: 'pinned', gramsPerHour: 60, prints: 8 })
  })

  it('fits each printer from its own prints only, and leaves resin printers to the height model', () => {
    const prints = recordedPrints([
      ...slicedOn('fast', 120, 10, 6),
      ...slicedOn('slow', 25, 10, 6),
      ...plate([{ requestId: 'model-1', copies: 1, amount: 12, minutes: 90 }], { unit: 'ml' }, 'resin'),
    ])
    const calibration = calibrateEstimates(prints, [fast, slow, resinPrinter], settings)

    expect(calibration.printers.fast.gramsPerHour).toBeCloseTo(120)
    expect(calibration.printers.slow.gramsPerHour).toBeCloseTo(25)
    expect(calibration.printers.resin).toBeUndefined()
  })

  it('leaves out of a printer’s rate the prints whose layer cooling, not extrusion, set their time', () => {
    // 8 g figurines 100 mm tall: 500 layers at 8 s each hold every one at about 67 minutes, whatever the printer's speed.
    const figurine = { modelVolumeMm3: 5_000, modelSurfaceAreaMm2: 3_000, modelHeightMm: 100 }
    const tall = Array.from({ length: 6 }, (_, index) =>
      plate([{ requestId: `figurine-${index}`, copies: 1, amount: 8, minutes: 67 }], {}, 'fast').map((item) => ({ ...item, ...figurine })),
    ).flat()

    const onlyTall = calibrateEstimates(recordedPrints(tall), [fast], settings)
    const mixed = calibrateEstimates(recordedPrints([...tall, ...slicedOn('fast', 120, 10, 5)]), [fast], settings)

    expect(onlyTall.printers.fast).toEqual({ source: 'default', prints: 0 })
    expect(mixed.printers.fast).toMatchObject({ source: 'calibrated', prints: 5 })
    expect(mixed.printers.fast.gramsPerHour).toBeCloseTo(120)
  })

  it('fits the supports-and-waste allowance of a print type from ten recorded prints', () => {
    const calibration = calibrateEstimates(recordedPrints(slicedOn('fast', 120, 8, 10)), [fast], settings)

    expect(calibration.supportsAndWastePercent.filament?.prints).toBe(10)
    expect(calibration.supportsAndWastePercent.filament?.percent).toBeCloseTo(8)
  })

  it('keeps the configured allowance below ten recorded prints', () => {
    const calibration = calibrateEstimates(recordedPrints(slicedOn('fast', 120, 8, 9)), [fast], settings)

    expect(calibration.supportsAndWastePercent.filament).toBeUndefined()
  })

  it('fits resin waste on top of its fixed amount per part', () => {
    const resin = Array.from({ length: 10 }, (_, index) => {
      const requestId = `model-${index}`
      const ml = (models[requestId].modelVolumeMm3! / 1_000) * 1.4 + settings.resinPerPartMl
      return plate([{ requestId, copies: 1, amount: ml, minutes: 90 }], { unit: 'ml' }, 'resin')
    }).flat()
    const calibration = calibrateEstimates(recordedPrints(resin), [resinPrinter], settings)

    expect(calibration.supportsAndWastePercent.resin?.percent).toBeCloseTo(40)
  })

  it('keeps a fitted allowance within what the setting allows', () => {
    const calibration = calibrateEstimates(recordedPrints(slicedOn('fast', 120, 900, 10)), [fast], settings)

    expect(calibration.supportsAndWastePercent.filament?.percent).toBe(200)
  })
})

describe('calibrated estimates', () => {
  const prints = recordedPrints([...slicedOn('fast', 120, 8, 10), ...slicedOn('slow', 25, 8, 2)])
  const calibration = calibrateEstimates(prints, [fast, slow], settings)

  it('times a print at its calibrated printer’s rate and says so', () => {
    const estimate = calibratedPrintEstimate({ ...models['model-3'], printType: 'filament', printerId: 'fast' }, settings, calibration)

    expect(estimate?.timeSource).toBe('calibrated')
    expect(estimate!.minutes!).toBeCloseTo((estimate!.material! / 120) * 60)
  })

  it('falls back to the default curve for an uncalibrated or unassigned printer', () => {
    const uncalibrated = calibratedPrintEstimate({ ...models['model-3'], printType: 'filament', printerId: 'slow' }, settings, calibration)
    const unassigned = calibratedPrintEstimate({ ...models['model-3'], printType: 'filament' }, settings, calibration)
    const plain = automaticPrintEstimate(
      { ...models['model-3'], printType: 'filament' },
      { ...settings, supportsAndWastePercent: { ...settings.supportsAndWastePercent, filament: 8 } },
    )

    expect(uncalibrated).toMatchObject({ timeSource: 'default', minutes: plain?.minutes })
    expect(unassigned).toMatchObject({ timeSource: 'default', minutes: plain?.minutes })
  })

  it('takes the fitted waste allowance and the material’s own density', () => {
    const light = calibratedPrintEstimate({ ...models['model-3'], printType: 'filament', densityGramsPerCm3: 1.04 }, settings, calibration)
    const modelled = modelMaterial({ ...models['model-3'], printType: 'filament', densityGramsPerCm3: 1.04 }, settings)!

    expect(light!.material!).toBeCloseTo(modelled * 1.08)
  })

  it('reports where the time came from even when no plates are recorded', () => {
    const empty = calibrateEstimates([], [{ ...fast, pinnedGramsPerHour: 90 }], settings)

    expect(calibratedPrintEstimate({ ...models['model-3'], printType: 'filament', printerId: 'fast' }, settings, empty)?.timeSource).toBe(
      'pinned',
    )
  })
})

describe('estimate error', () => {
  it('measures the calibrated estimate closer to recorded plates than the uncalibrated one', () => {
    const plates = [...slicedOn('fast', 140, 6, 12), ...slicedOn('slow', 22, 6, 12)]
    const prints = recordedPrints(plates)
    const calibration = calibrateEstimates(prints, [fast, slow], settings)
    const uncalibrated = calibrateEstimates([], [fast, slow], settings)

    const before = estimateError(prints, settings, uncalibrated)
    const after = estimateError(prints, settings, calibration)

    expect(after.prints).toBe(24)
    expect(after.minutes!.median).toBeLessThan(before.minutes!.median)
    expect(after.minutes!.p90).toBeLessThan(before.minutes!.p90)
    expect(after.material!.median).toBeLessThan(before.material!.median)
    expect(after.minutes!.median).toBeLessThan(0.05)
  })

  it('gives the median and 90th percentile of the relative errors', () => {
    const prints = recordedPrints(slicedOn('fast', 120, 10, 10)).map((print, index) => ({
      ...print,
      minutes: print.minutes * (1 + (index + 1) / 100),
    }))
    const calibration = calibrateEstimates(prints, [{ ...fast, pinnedGramsPerHour: 120 }], {
      ...settings,
      supportsAndWastePercent: { ...settings.supportsAndWastePercent, filament: 10 },
    })

    const error = estimateError(prints, settings, calibration)

    // Recorded times run 1% to 10% over the rate, so the estimate falls short of each by 1/1.01 … 1/1.10.
    expect(error.minutes!.median).toBeCloseTo(1 - 1 / 1.055, 2)
    expect(error.minutes!.p90).toBeCloseTo(1 - 1 / 1.09, 2)
  })

  it('reports no figures without recorded prints', () => {
    expect(estimateError([], settings, calibrateEstimates([], [], settings))).toEqual({ prints: 0 })
  })
})

describe('held-out estimate error', () => {
  /** What the estimate of each print's request would be if its own plates had never been recorded. */
  const refitWithout = (prints: RecordedPrint[], measured: RecordedPrint[], printers: CalibrationPrinter[]) =>
    measured.map((print) => {
      const others = prints.filter(({ requestId }) => requestId !== print.requestId)
      return estimateError([print], settings, calibrateEstimates(others, printers, settings))
    })

  it('measures each print with the calibration fitted on every other request’s plates', () => {
    // Twelve models on a fast printer, the first one printed a second time and slower; five on a slow printer, so holding
    // one of them out drops it below the prints a rate needs.
    const prints = recordedPrints([
      ...slicedOn('fast', 140, 6, 12),
      ...plate([{ requestId: 'model-0', copies: 1, amount: 30, minutes: 40 }], {}, 'fast'),
      ...slicedOn('slow', 22, 30, 5),
    ])
    const printers = [fast, slow]
    const measured = prints.filter(({ requestId }) => ['model-0', 'model-3', 'model-5'].includes(requestId))

    const error = heldOutEstimateError(prints, measured, printers, settings)

    const expected = refitWithout(prints, measured, printers)
    const errors = (key: 'minutes' | 'material') => expected.map((each) => each[key]!.median).sort((left, right) => left - right)
    expect(error.prints).toBe(measured.length)
    expect(error.minutes!.median).toBeCloseTo(median(errors('minutes')), 9)
    expect(error.material!.median).toBeCloseTo(median(errors('material')), 9)
    expect(error.minutes!.median).toBeGreaterThan(
      estimateError(measured, settings, calibrateEstimates(prints, printers, settings)).minutes!.median,
    )
  })

  it('keeps an operator’s pinned rate however few prints are left', () => {
    const prints = recordedPrints(slicedOn('fast', 120, 10, 5))
    const pinned = [{ ...fast, pinnedGramsPerHour: 120 }]

    const error = heldOutEstimateError(prints, prints, pinned, settings)

    expect(error).toEqual(estimateError(prints, settings, calibrateEstimates([], pinned, settings)))
  })

  it('reports no figures without measured prints', () => {
    expect(heldOutEstimateError(recordedPrints(slicedOn('fast', 120, 10, 6)), [], [fast], settings)).toEqual({ prints: 0 })
  })

  it('gives each measured print its own error, in order, as the summary sums them up', () => {
    const prints = recordedPrints(slicedOn('fast', 140, 6, 12))
    const measured = [prints[4], prints[1], prints[7]]

    const errors = heldOutPrintErrors(prints, measured, [fast], settings)

    expect(errors).toHaveLength(3)
    expect(errors.map((error, index) => heldOutPrintErrors(prints, [measured[index]], [fast], settings)[0])).toEqual(errors)
    expect(summarizedError(errors)).toEqual(heldOutEstimateError(prints, measured, [fast], settings))
  })
})

function median(sorted: number[]) {
  const middle = (sorted.length - 1) / 2
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2
}

describe('calibration report', () => {
  const named = [
    { ...fast, name: 'Fast', pinnedGramsPerHour: 90 },
    { ...slow, name: 'Slow' },
    { id: 'old', name: 'Old', printType: 'filament' as const, archived: true },
    { ...resinPrinter, name: 'Resin' },
  ]

  it('lists each active filament printer with the rate it uses and what its plates measured beside a pin', () => {
    const prints = recordedPrints([...slicedOn('fast', 120, 10, 6), ...slicedOn('slow', 25, 10, 3)])

    const report = calibrationReport(prints, named, settings)

    expect(report.printers.map(({ name }) => name)).toEqual(['Fast', 'Slow'])
    expect(report.printers[0]).toMatchObject({ id: 'fast', source: 'pinned', gramsPerHour: 90, prints: 6 })
    expect(report.printers[0].measured).toMatchObject({ source: 'calibrated', prints: 6 })
    expect(report.printers[0].measured.gramsPerHour).toBeCloseTo(120)
    expect(report.printers[1]).toMatchObject({ source: 'default', prints: 3, measured: { source: 'default', prints: 3 } })
  })

  it('reports the fitted allowance and the calibrated error beside the default one', () => {
    const prints = recordedPrints([...slicedOn('slow', 22, 30, 12)])

    const report = calibrationReport(prints, named, settings)

    expect(report.supportsAndWastePercent.filament).toMatchObject({ prints: 12 })
    expect(report.supportsAndWastePercent.filament!.percent).toBeCloseTo(30)
    expect(report.error.calibrated.prints).toBe(12)
    expect(report.error.calibrated.minutes!.median).toBeLessThan(report.error.uncalibrated.minutes!.median)
  })
})

describe('pinned rate entry', () => {
  it('reads an empty entry as no pin and a rate inside the limits as a pin', () => {
    expect(pinnedRateEntry('  ')).toEqual({ valid: true })
    expect(pinnedRateEntry('95.5')).toEqual({ pin: 95.5, valid: true })
  })

  it('refuses a rate outside the limits', () => {
    expect(pinnedRateEntry('0').valid).toBe(false)
    expect(pinnedRateEntry('2001').valid).toBe(false)
  })

  it('refuses an entry the field could not read, so it never clears a stored pin', () => {
    // A number field gives '' for letters or a comma decimal it rejects; only its validity tells them apart from empty.
    expect(pinnedRateEntry('', true)).toEqual({ valid: false })
  })
})
