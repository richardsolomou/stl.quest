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
export type RecordedPrint = PrintGeometry & { requestId: string; printerId?: string; printType: PrintType; amount: number; minutes: number }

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
  const throughput = (printer: CalibrationPrinter): PrinterThroughput => {
    const own = prints.filter((print) => print.printerId === printer.id && print.printType === 'filament' && extrusionBound(print))
    if (positive(printer.pinnedGramsPerHour)) return { source: 'pinned', gramsPerHour: printer.pinnedGramsPerHour, prints: own.length }
    if (own.length < CALIBRATED_PRINTER_MIN_PRINTS) return { source: 'default', prints: own.length }
    const grams = sum(own.map(({ amount }) => amount))
    const hours = sum(own.map(({ minutes }) => minutes)) / 60
    return { source: 'calibrated', gramsPerHour: grams / hours, prints: own.length }
  }
  const allowance = (printType: PrintType) => {
    const fitted = prints.flatMap((print) => {
      const modelled = print.printType === printType ? modelMaterial({ ...print, printType }, settings) : undefined
      return positive(modelled) ? [{ recorded: print.amount - perPartMaterial(printType, settings), modelled }] : []
    })
    if (fitted.length < CALIBRATED_WASTE_MIN_PRINTS) return []
    const { min, max } = MATERIAL_ESTIMATE_LIMITS.supportsAndWastePercent
    const percent = (sum(fitted.map(({ recorded }) => recorded)) / sum(fitted.map(({ modelled }) => modelled)) - 1) * 100
    return [[printType, { percent: Math.min(max, Math.max(min, percent)), prints: fitted.length }] as const]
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

/**
 * The median and 90th-percentile relative error of the calibrated estimate against the recorded prints it was fitted
 * from, for time and for material. It measures the fit on its own data, so it reads a little better than a new print.
 */
export function estimateError(
  prints: RecordedPrint[],
  settings: MaterialEstimateSettings,
  calibration: EstimateCalibration,
): EstimateError {
  const errors = prints.map((print) => {
    const estimate = calibratedPrintEstimate(print, settings, calibration)
    return {
      minutes: estimate?.minutes === undefined ? undefined : Math.abs(estimate.minutes - print.minutes) / print.minutes,
      material: estimate?.material === undefined ? undefined : Math.abs(estimate.material - print.amount) / print.amount,
    }
  })
  const minutes = errorSpread(errors.flatMap((error) => (error.minutes === undefined ? [] : [error.minutes])))
  const material = errorSpread(errors.flatMap((error) => (error.material === undefined ? [] : [error.material])))
  return { prints: prints.length, ...(minutes && { minutes }), ...(material && { material }) }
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

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0)
}

function positive(value?: number): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}
