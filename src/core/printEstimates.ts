import { DEFAULT_LOCALE, type Locale, type Messages } from './i18n'
import { PRINT_TYPES, type PrintType, type PublicPrintRequest } from './types'

export const DEFAULT_FILAMENT_DENSITY_G_PER_CM3 = 1.24
const FILAMENT_LINE_WIDTH_MM = 0.45
const FILAMENT_MIN_GRAMS_PER_HOUR = 30
const FILAMENT_MAX_GRAMS_PER_HOUR = 45
const FILAMENT_THROUGHPUT_TRANSITION_G = 50
const FILAMENT_STARTUP_MINUTES = 4
const FILAMENT_LAYER_HEIGHT_MM = 0.2
const FILAMENT_MINIMUM_LAYER_SECONDS = 8
const RESIN_STARTUP_MINUTES = 5
const RESIN_MINUTES_PER_MM = 2.7

export type PrintEstimate = { material?: number; materialUnit: 'g' | 'ml'; minutes?: number }

/**
 * How the workspace slices, which turns model geometry into material: filament walls and infill as its slicer profile
 * sets them, a percent per print type on top for supports, rafts, purge, and failed bits, and for resin a fixed amount
 * per part, since small parts carry proportionally more support and raft.
 */
export type MaterialEstimateSettings = {
  supportsAndWastePercent: Record<PrintType, number>
  resinPerPartMl: number
  filamentInfillPercent: number
  filamentWalls: number
}

export const DEFAULT_MATERIAL_ESTIMATE_SETTINGS: MaterialEstimateSettings = {
  supportsAndWastePercent: { resin: 60, filament: 25 },
  resinPerPartMl: 1,
  filamentInfillPercent: 15,
  filamentWalls: 2,
}

export const MATERIAL_ESTIMATE_LIMITS = {
  supportsAndWastePercent: { min: 0, max: 200 },
  resinPerPartMl: { min: 0, max: 100 },
  filamentInfillPercent: { min: 0, max: 100 },
  filamentWalls: { min: 1, max: 20 },
} as const

export function validMaterialEstimateSettings(settings: MaterialEstimateSettings) {
  const within = (value: number, { min, max }: { min: number; max: number }) => Number.isFinite(value) && value >= min && value <= max
  return (
    PRINT_TYPES.every((printType) =>
      within(settings.supportsAndWastePercent[printType], MATERIAL_ESTIMATE_LIMITS.supportsAndWastePercent),
    ) &&
    within(settings.resinPerPartMl, MATERIAL_ESTIMATE_LIMITS.resinPerPartMl) &&
    within(settings.filamentInfillPercent, MATERIAL_ESTIMATE_LIMITS.filamentInfillPercent) &&
    Number.isInteger(settings.filamentWalls) &&
    within(settings.filamentWalls, MATERIAL_ESTIMATE_LIMITS.filamentWalls)
  )
}

export type EstimateGeometry = { modelVolumeMm3?: number; modelSurfaceAreaMm2?: number; modelHeightMm?: number }

/**
 * Filament time follows the grams extruded, supports and purge included: at the printer's measured `gramsPerHour` when
 * it has one, which already covers its warm-up, else on a curve that speeds up with larger prints. Resin time follows
 * height alone. `densityGramsPerCm3` is the filament's own, when known.
 */
export function automaticPrintEstimate(
  input: EstimateGeometry & { printType?: PrintType; gramsPerHour?: number; densityGramsPerCm3?: number },
  settings: MaterialEstimateSettings,
): PrintEstimate | undefined {
  if (!input.printType) return undefined
  const allowance = 1 + settings.supportsAndWastePercent[input.printType] / 100
  const modelled = modelMaterial({ ...input, printType: input.printType }, settings)
  const material = modelled === undefined ? undefined : modelled * allowance + perPartMaterial(input.printType, settings)
  if (input.printType === 'resin') {
    return {
      material,
      materialUnit: 'ml',
      minutes: positive(input.modelHeightMm) ? RESIN_STARTUP_MINUTES + input.modelHeightMm * RESIN_MINUTES_PER_MM : undefined,
    }
  }
  return { material, materialUnit: 'g', minutes: filamentMinutes(material, input.modelHeightMm, input.gramsPerHour) }
}

/**
 * The material the model itself takes before the supports-and-waste allowance: the shell and infill grams a filament
 * slicer lays down, or a resin model's volume in millilitres.
 */
export function modelMaterial(
  input: EstimateGeometry & { printType: PrintType; densityGramsPerCm3?: number },
  settings: Pick<MaterialEstimateSettings, 'filamentWalls' | 'filamentInfillPercent'>,
) {
  if (!positive(input.modelVolumeMm3)) return undefined
  const volumeMl = input.modelVolumeMm3 / 1_000
  if (input.printType === 'resin') return volumeMl
  const density = positive(input.densityGramsPerCm3) ? input.densityGramsPerCm3 : DEFAULT_FILAMENT_DENSITY_G_PER_CM3
  if (!positive(input.modelSurfaceAreaMm2)) return volumeMl * density
  const shellMm3 = Math.min(input.modelVolumeMm3, input.modelSurfaceAreaMm2 * settings.filamentWalls * FILAMENT_LINE_WIDTH_MM)
  const printedMm3 = shellMm3 + (input.modelVolumeMm3 - shellMm3) * (settings.filamentInfillPercent / 100)
  return (printedMm3 / 1_000) * density
}

/** The fixed amount every part takes on top of its model, whatever its size: resin's support and raft. */
export function perPartMaterial(printType: PrintType, settings: Pick<MaterialEstimateSettings, 'resinPerPartMl'>) {
  return printType === 'resin' ? settings.resinPerPartMl : 0
}

/** The floor a filament print's time never drops below however fast it extrudes: each layer's minimum cooling time. */
export function filamentLayerMinutes(heightMm?: number) {
  return positive(heightMm) ? (heightMm / FILAMENT_LAYER_HEIGHT_MM) * (FILAMENT_MINIMUM_LAYER_SECONDS / 60) : undefined
}

/** A measured rate already covers the printer's warm-up, so only the curve adds it. */
function filamentMinutes(material?: number, heightMm?: number, measuredGramsPerHour?: number) {
  const measured = positive(measuredGramsPerHour)
  const gramsPerHour = measured
    ? measuredGramsPerHour
    : positive(material)
      ? FILAMENT_MIN_GRAMS_PER_HOUR +
        (FILAMENT_MAX_GRAMS_PER_HOUR - FILAMENT_MIN_GRAMS_PER_HOUR) * (1 - Math.exp(-material / FILAMENT_THROUGHPUT_TRANSITION_G))
      : undefined
  const extrusionMinutes = positive(material) && gramsPerHour ? (material / gramsPerHour) * 60 : undefined
  const layerMinutes = filamentLayerMinutes(heightMm)
  const printingMinutes = Math.max(extrusionMinutes ?? 0, layerMinutes ?? 0)
  return printingMinutes ? (measured ? 0 : FILAMENT_STARTUP_MINUTES) + printingMinutes : undefined
}

/** A print's estimate per copy: the admin's adjustments where set, otherwise the automatic estimate. */
export function requestPrintEstimate(
  request: Pick<
    PublicPrintRequest,
    | 'printType'
    | 'automaticEstimatedMaterial'
    | 'automaticEstimatedPrintMinutes'
    | 'estimatedMaterialUnit'
    | 'estimatedMaterialOverride'
    | 'estimatedPrintMinutesOverride'
  >,
) {
  if (!request.printType) return undefined
  return {
    material: request.estimatedMaterialOverride ?? request.automaticEstimatedMaterial,
    materialUnit: request.estimatedMaterialUnit ?? (request.printType === 'resin' ? 'ml' : 'g'),
    minutes: request.estimatedPrintMinutesOverride ?? request.automaticEstimatedPrintMinutes,
    materialAdjusted: request.estimatedMaterialOverride !== undefined,
    minutesAdjusted: request.estimatedPrintMinutesOverride !== undefined,
  }
}

/** The geometry a fresh or replaced model still owes, so the missing estimate reads as pending rather than absent. */
export function estimatePending(request: Pick<PublicPrintRequest, 'estimateGeometryStatus'>) {
  return request.estimateGeometryStatus === 'pending' || request.estimateGeometryStatus === 'running'
}

export function formatEstimateMaterial(value: number, locale: Locale = DEFAULT_LOCALE) {
  const [minimumFractionDigits, maximumFractionDigits] = value >= 100 ? [0, 0] : value >= 10 ? [1, 1] : [0, 2]
  return new Intl.NumberFormat(locale, { minimumFractionDigits, maximumFractionDigits, useGrouping: false }).format(value)
}

export function formatEstimateTime(minutes: number, t: Messages['requests']) {
  const rounded = Math.max(1, Math.round(minutes))
  return t.estimateTime(Math.floor(rounded / 60), rounded % 60)
}

function positive(value?: number): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}
