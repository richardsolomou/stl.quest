import type { PlateRecording } from './plates'
import {
  automaticPrintEstimate,
  filamentLayerMinutes,
  MATERIAL_ESTIMATE_LIMITS,
  modelMaterial,
  perPartMaterial,
  type EstimateGeometry,
  type MaterialEstimateSettings,
  type PrintEstimate,
} from './printEstimates'
import { PRINT_TYPES, type PrintRequest, type PrintType } from './types'

/**
 * Calibrates the geometry estimate from the workspace's own recorded plates: each filament printer's measured grams per
 * hour, and per print type the supports-and-waste allowance its slicer actually adds. Fitted values are worked out on
 * every read from the plates, never stored; only an operator's pinned rate is.
 */

/** Recorded prints a printer needs before its own rate replaces the default curve. */
export const CALIBRATED_PRINTER_MIN_PRINTS = 5
/** The grams per hour an operator may pin on a filament printer. */
export const PINNED_GRAMS_PER_HOUR_LIMITS = { min: 1, max: 2_000 } as const

/**
 * What an operator typed into a printer's pin field. Empty clears the pin; an entry the field could not read as a
 * number (`unreadable`, such as letters or a comma decimal some browsers reject) is invalid, never an empty pin, so it
 * cannot delete the stored rate.
 */
export function pinnedRateEntry(entry: string, unreadable = false): { pin?: number; valid: boolean } {
  if (unreadable) return { valid: false }
  if (entry.trim() === '') return { valid: true }
  const pin = Number(entry)
  return { pin, valid: pin >= PINNED_GRAMS_PER_HOUR_LIMITS.min && pin <= PINNED_GRAMS_PER_HOUR_LIMITS.max }
}
/** Recorded prints of a print type needed before its fitted allowance replaces the configured one. */
export const CALIBRATED_WASTE_MIN_PRINTS = 10
/**
 * How far above its layer-time floor a recorded print must run to count toward its printer's rate. Nearer the floor,
 * layer cooling, not extrusion, set its time, and counting it would slow the rate every larger print is timed at.
 */
const EXTRUSION_BOUND_FLOOR_MULTIPLE = 1.5
/**
 * How many of the latest recorded plates the fit reads, so its cost on every request list stays bounded however many
 * plates a workspace runs, and a printer's rate follows how it prints now.
 */
export const CALIBRATION_HISTORY_LIMIT = 2_000

/** What a print's estimate reads from its model, and the density of the filament it is made in when known. */
export type PrintGeometry = EstimateGeometry & { densityGramsPerCm3?: number }

/** One print recorded on a plate with figures of its own, per copy, beside the geometry its estimate reads. */
export type RecordedPrint = PrintGeometry & {
  requestId: string
  /** The request's model revision the print's plate was built from, which is the request's revision still. */
  modelRevision: number
  /**
   * Whether the plate was recorded while every model change raised that revision. Only then can a slicer estimate of the
   * revision stand beside the print; the geometry estimate reads the request's model either way.
   */
  modelRevisionVerified: boolean
  printerId?: string
  printType: PrintType
  amount: number
  minutes: number
}

/** Where an estimate's print time came from: the printer's recorded plates, an operator's pinned rate, or the default curve. */
export type EstimateTimeSource = 'calibrated' | 'pinned' | 'default'

export type PrinterThroughput = { source: EstimateTimeSource; gramsPerHour?: number; prints: number }

export type EstimateCalibration = {
  /** Each filament printer's rate, with how many recorded prints it came from. */
  printers: Record<string, PrinterThroughput>
  /** The fitted allowance of each print type with enough recorded prints. */
  supportsAndWastePercent: Partial<Record<PrintType, { percent: number; prints: number }>>
}

export type CalibrationPrinter = { id: string; printType: PrintType; pinnedGramsPerHour?: number }

/** A print on a recorded plate, beside its plate's recording and its model's geometry, as the repository reads it. */
export type RecordedPlateItem = PrintGeometry & {
  printerId?: string
  method: PlateRecording['method']
  unit: PlateRecording['unit']
  otherAmount: number
  /** The plate's whole run time, which a print had to itself when it was alone on the plate. */
  plateMinutes?: number
  requestId: string
  /** The model revision the plate was built from; the repository reads only items whose request still has it. */
  modelRevision: number
  /** Whether the plate was recorded while every model change raised `modelRevision` (see `RecordedPrint`). */
  modelRevisionVerified: boolean
  copies: number
  amount?: number
  minutes?: number
  /** The material the print names, from which the service reads its filament's density. */
  materialId?: string
}

/** No recorded plates: every printer on the default curve and the configured allowances. */
export const UNCALIBRATED: EstimateCalibration = { printers: {}, supportsAndWastePercent: {} }

/**
 * The prints recorded plates measured for themselves: those a slicer file measured object by object, and a print that
 * had a plate to itself, which took the plate's whole run. A share of a plate split by model volume, estimate, or copies
 * is the split's figure, not the print's, so it is left out, even after the other prints on it were deleted. Figures are
 * per copy.
 */
export function recordedPrints(items: RecordedPlateItem[]): RecordedPrint[] {
  return items.flatMap(({ method, unit, otherAmount, plateMinutes, copies, amount, minutes, ...print }) => {
    const wholeRun = otherAmount === 0 && positive(plateMinutes) && positive(minutes) && minutes >= plateMinutes * (1 - 1e-9)
    const ownFigures = method === 'measured' || wholeRun
    if (!ownFigures || !positive(amount) || !positive(minutes) || copies < 1) return []
    const printType: PrintType = unit === 'ml' ? 'resin' : 'filament'
    return [{ ...print, printType, amount: amount / copies, minutes: minutes / copies }]
  })
}

/**
 * Fits each filament printer's grams per hour from its recorded prints once it has enough, unless an operator pinned
 * one, and each print type's supports-and-waste allowance: what the recorded prints used over what their models take.
 */
export function calibrateEstimates(
  prints: RecordedPrint[],
  printers: CalibrationPrinter[],
  settings: MaterialEstimateSettings,
): EstimateCalibration {
  return calibrationFrom(fitTotals(prints, settings), printers)
}

/**
 * What the fit sums from recorded prints: per printer, the prints its extrusion timed and what they laid down in how
 * long; per print type, the prints with a modelled amount and what they used beside it. Being sums, one request's share
 * can be taken back out without fitting again.
 */
type FitTotals = {
  printers: Map<string, { prints: number; grams: number; minutes: number }>
  printTypes: Map<PrintType, { prints: number; recorded: number; modelled: number }>
}

function fitTotals(prints: RecordedPrint[], settings: MaterialEstimateSettings): FitTotals {
  const totals: FitTotals = { printers: new Map(), printTypes: new Map() }
  for (const print of prints) {
    if (print.printerId && print.printType === 'filament' && extrusionBound(print)) {
      const printer = totals.printers.get(print.printerId) ?? { prints: 0, grams: 0, minutes: 0 }
      totals.printers.set(print.printerId, {
        prints: printer.prints + 1,
        grams: printer.grams + print.amount,
        minutes: printer.minutes + print.minutes,
      })
    }
    const modelled = modelMaterial(print, settings)
    if (positive(modelled)) {
      const printType = totals.printTypes.get(print.printType) ?? { prints: 0, recorded: 0, modelled: 0 }
      totals.printTypes.set(print.printType, {
        prints: printType.prints + 1,
        recorded: printType.recorded + (print.amount - perPartMaterial(print.printType, settings)),
        modelled: printType.modelled + modelled,
      })
    }
  }
  return totals
}

/**
 * The totals of `all` without those of `part`, which must be summed from a subset of the prints `all` was, kept only
 * for the printers in `printerIds`.
 */
function withoutTotals(all: FitTotals, part: FitTotals, printerIds: string[]): FitTotals {
  return {
    printers: new Map(
      printerIds.flatMap((id) => {
        const total = all.printers.get(id)
        return total ? [[id, less(total, part.printers.get(id))] as const] : []
      }),
    ),
    printTypes: new Map([...all.printTypes].map(([printType, total]) => [printType, less(total, part.printTypes.get(printType))])),
  }
}

function less<T extends Record<string, number>>(whole: T, share: T | undefined): T {
  if (!share) return whole
  return Object.fromEntries(Object.entries(whole).map(([key, value]) => [key, value - share[key]])) as T
}

function calibrationFrom(totals: FitTotals, printers: CalibrationPrinter[]): EstimateCalibration {
  const throughput = (printer: CalibrationPrinter): PrinterThroughput => {
    const own = totals.printers.get(printer.id) ?? { prints: 0, grams: 0, minutes: 0 }
    if (positive(printer.pinnedGramsPerHour)) return { source: 'pinned', gramsPerHour: printer.pinnedGramsPerHour, prints: own.prints }
    if (own.prints < CALIBRATED_PRINTER_MIN_PRINTS) return { source: 'default', prints: own.prints }
    return { source: 'calibrated', gramsPerHour: own.grams / (own.minutes / 60), prints: own.prints }
  }
  const allowance = (printType: PrintType) => {
    const fitted = totals.printTypes.get(printType)
    if (!fitted || fitted.prints < CALIBRATED_WASTE_MIN_PRINTS) return []
    const { min, max } = MATERIAL_ESTIMATE_LIMITS.supportsAndWastePercent
    const percent = (fitted.recorded / fitted.modelled - 1) * 100
    return [[printType, { percent: Math.min(max, Math.max(min, percent)), prints: fitted.prints }] as const]
  }
  return {
    printers: Object.fromEntries(
      printers.filter(({ printType }) => printType === 'filament').map((printer) => [printer.id, throughput(printer)]),
    ),
    supportsAndWastePercent: Object.fromEntries(PRINT_TYPES.flatMap(allowance)),
  }
}

/** How many printers time their estimates by their own recorded plates. */
export function calibratedPrinters(calibration: EstimateCalibration) {
  return Object.values(calibration.printers).filter(({ source }) => source === 'calibrated').length
}

/** A print's estimate with the workspace's calibration applied, and where its time came from. */
export function calibratedPrintEstimate(
  input: PrintGeometry & { printType?: PrintType; printerId?: string },
  settings: MaterialEstimateSettings,
  calibration: EstimateCalibration,
): (PrintEstimate & { timeSource: EstimateTimeSource }) | undefined {
  if (!input.printType) return undefined
  const throughput = input.printType === 'filament' && input.printerId ? calibration.printers[input.printerId] : undefined
  const estimate = automaticPrintEstimate({ ...input, gramsPerHour: throughput?.gramsPerHour }, calibratedSettings(settings, calibration))
  return estimate && { ...estimate, timeSource: throughput?.source ?? 'default' }
}

/**
 * The automatic estimate a listed print carries, in the print type it resolves to, on its assigned printer and in its
 * material, worked out on every read so settings and newly recorded plates apply at once.
 */
export function automaticEstimateFields(
  request: Pick<PrintRequest, 'modelDimensions' | 'modelVolumeMm3' | 'modelSurfaceAreaMm2'> & {
    printerId?: string
    densityGramsPerCm3?: number
  },
  printType: PrintType | undefined,
  settings: MaterialEstimateSettings,
  calibration: EstimateCalibration,
) {
  const estimate = calibratedPrintEstimate(
    {
      printType,
      printerId: request.printerId,
      densityGramsPerCm3: request.densityGramsPerCm3,
      modelVolumeMm3: request.modelVolumeMm3,
      modelSurfaceAreaMm2: request.modelSurfaceAreaMm2,
      modelHeightMm: request.modelDimensions?.heightMm,
    },
    settings,
    calibration,
  )
  return {
    automaticEstimatedMaterial: estimate?.material,
    automaticEstimatedPrintMinutes: estimate?.minutes,
    automaticEstimateTimeSource: estimate?.minutes === undefined ? undefined : estimate.timeSource,
    estimatedMaterialUnit: estimate?.materialUnit,
  }
}

/** The configured estimate settings with each fitted allowance in place of the configured one. */
function calibratedSettings(settings: MaterialEstimateSettings, calibration: EstimateCalibration): MaterialEstimateSettings {
  const fitted = calibration.supportsAndWastePercent
  return {
    ...settings,
    supportsAndWastePercent: Object.fromEntries(
      PRINT_TYPES.map((printType) => [printType, fitted[printType]?.percent ?? settings.supportsAndWastePercent[printType]]),
    ) as Record<PrintType, number>,
  }
}

export type ErrorSpread = { median: number; p90: number }
/** How far estimates land from recorded prints, as fractions of the recorded figure. */
export type EstimateError = { prints: number; minutes?: ErrorSpread; material?: ErrorSpread }
/** How far one estimate lands from one recorded print, as fractions of the recorded figure; absent where it has none. */
export type PrintError = { minutes?: number; material?: number }

/**
 * The median and 90th-percentile relative error of the calibrated estimate against the recorded prints it was fitted
 * from, for time and for material. It measures the fit on its own data, so it reads a little better than a new print.
 */
export function estimateError(
  prints: RecordedPrint[],
  settings: MaterialEstimateSettings,
  calibration: EstimateCalibration,
): EstimateError {
  return errorAgainst(prints, (print) => calibratedPrintEstimate(print, settings, calibration))
}

/**
 * The error of the geometry estimate on each `measured` print as on new work: calibrated on every recorded print in
 * `prints` except its own request's, so no print is measured with a calibration it helped fit.
 */
export function heldOutEstimateError(
  prints: RecordedPrint[],
  measured: RecordedPrint[],
  printers: CalibrationPrinter[],
  settings: MaterialEstimateSettings,
): EstimateError {
  return summarizedError(heldOutPrintErrors(prints, measured, printers, settings))
}

/** The geometry estimate's error on each `measured` print, in its order, as `heldOutEstimateError` sums them up. */
export function heldOutPrintErrors(
  prints: RecordedPrint[],
  measured: RecordedPrint[],
  printers: CalibrationPrinter[],
  settings: MaterialEstimateSettings,
): PrintError[] {
  const all = fitTotals(prints, settings)
  const byRequest = new Map<string, RecordedPrint[]>()
  for (const print of prints) {
    const own = byRequest.get(print.requestId)
    if (own) own.push(print)
    else byRequest.set(print.requestId, [print])
  }
  const printerById = new Map(printers.map((printer) => [printer.id, printer]))
  const shares = new Map<string, FitTotals>()
  const calibrations = new Map<string, EstimateCalibration>()
  // A print's estimate reads only its own printer's rate and the allowances, so each calibration holds just that printer.
  const heldOut = ({ requestId, printerId }: RecordedPrint) => {
    const key = `${requestId}\n${printerId ?? ''}`
    let calibration = calibrations.get(key)
    if (!calibration) {
      let share = shares.get(requestId)
      if (!share) {
        share = fitTotals(byRequest.get(requestId) ?? [], settings)
        shares.set(requestId, share)
      }
      const printer = printerId === undefined ? undefined : printerById.get(printerId)
      calibration = calibrationFrom(withoutTotals(all, share, printer ? [printer.id] : []), printer ? [printer] : [])
      calibrations.set(key, calibration)
    }
    return calibration
  }
  return printErrors(measured, (print) => calibratedPrintEstimate(print, settings, heldOut(print)))
}

function errorAgainst(prints: RecordedPrint[], estimateOf: (print: RecordedPrint) => PrintEstimate | undefined): EstimateError {
  return summarizedError(printErrors(prints, estimateOf))
}

function printErrors(prints: RecordedPrint[], estimateOf: (print: RecordedPrint) => PrintEstimate | undefined): PrintError[] {
  return prints.map((print) => {
    const estimate = estimateOf(print)
    return {
      ...(estimate?.minutes !== undefined && { minutes: Math.abs(estimate.minutes - print.minutes) / print.minutes }),
      ...(estimate?.material !== undefined && { material: Math.abs(estimate.material - print.amount) / print.amount }),
    }
  })
}

/** The spread of each measure over the prints that have an error for it, beside how many prints were measured. */
export function summarizedError(errors: PrintError[]): EstimateError {
  const minutes = errorSpread(errors.flatMap((error) => (error.minutes === undefined ? [] : [error.minutes])))
  const material = errorSpread(errors.flatMap((error) => (error.material === undefined ? [] : [error.material])))
  return { prints: errors.length, ...(minutes && { minutes }), ...(material && { material }) }
}

/** A filament printer's line in Settings → Pricing: the rate its estimates use, and what its plates measured beside a pin. */
export type PrinterCalibration = PrinterThroughput & { id: string; name: string; measured: PrinterThroughput }

export type CalibrationReport = {
  printers: PrinterCalibration[]
  supportsAndWastePercent: EstimateCalibration['supportsAndWastePercent']
  /** How close the calibrated estimate lands on the recorded prints, and how close the default would have. */
  error: { calibrated: EstimateError; uncalibrated: EstimateError }
}

/** What Settings → Pricing shows of the calibration, for the active filament printers. */
export function calibrationReport(
  prints: RecordedPrint[],
  printers: (CalibrationPrinter & { name: string; archived?: boolean })[],
  settings: MaterialEstimateSettings,
): CalibrationReport {
  const calibration = calibrateEstimates(prints, printers, settings)
  const measured = calibrateEstimates(
    prints,
    printers.map((printer) => ({ ...printer, pinnedGramsPerHour: undefined })),
    settings,
  )
  return {
    printers: printers
      .filter(({ printType, archived }) => printType === 'filament' && !archived)
      .map(({ id, name }) => ({ id, name, ...calibration.printers[id], measured: measured.printers[id] })),
    supportsAndWastePercent: calibration.supportsAndWastePercent,
    error: { calibrated: estimateError(prints, settings, calibration), uncalibrated: estimateError(prints, settings, UNCALIBRATED) },
  }
}

/** The median and 90th percentile of relative errors, or undefined when there are none. */
export function errorSpread(values: number[]): ErrorSpread | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((left, right) => left - right)
  return { median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9) }
}

/** The value at fraction `at` of a sorted list, between neighbours where it falls between them. */
function percentile(sorted: number[], at: number) {
  const position = (sorted.length - 1) * at
  const below = Math.floor(position)
  const above = Math.min(sorted.length - 1, below + 1)
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below)
}

/** Whether a recorded print ran long enough past its layer-time floor that its extrusion, not cooling, set its time. */
function extrusionBound({ minutes, modelHeightMm }: RecordedPrint) {
  const floor = filamentLayerMinutes(modelHeightMm)
  return floor === undefined || minutes >= floor * EXTRUSION_BOUND_FLOOR_MULTIPLE
}

function positive(value?: number): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}
