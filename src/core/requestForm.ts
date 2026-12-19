import { consumablesOfKind, type Consumable } from './consumables'
import type { EquipmentItem } from './equipment'
import { priceRequest, roundQuote, type PriceCalculatorCurrency, type PriceCalculatorSettings } from './priceCalculator'
import { automaticPrintEstimate } from './printEstimates'
import { MAX_REQUEST_QUANTITY, MIN_REQUEST_QUANTITY } from './request'
import type { ModelDimensions, PrintType } from './types'

export const REQUEST_FORM_SETTING = 'request-form'

/**
 * How a workspace takes requests from people outside it: whether its public form is open, whether that form shows an
 * estimate, and how the estimate is shaped. A price is never charged here; it is only ever an estimate the operator confirms.
 */
export type RequestFormSettings = {
  enabled: boolean
  showPrices: boolean
  /** The least a whole order is quoted at, in the workspace currency; 0 for none. */
  minimumOrderPrice: number
  /** Each copy's price rounds up to a multiple of this, in the workspace currency; 0 keeps the currency's own precision. */
  priceRoundingStep: number
  /** The workspace's own line under the estimate; empty for the default wording. */
  priceNote: string
}

export const DEFAULT_REQUEST_FORM_SETTINGS: RequestFormSettings = {
  enabled: false,
  showPrices: false,
  minimumOrderPrice: 0,
  priceRoundingStep: 0,
  priceNote: '',
}

export const REQUEST_FORM_LIMITS = {
  minimumOrderPrice: { min: 0, max: 100_000 },
  priceRoundingStep: { min: 0, max: 10_000 },
  priceNoteLength: 200,
} as const

/** Whether every amount is within its limits and the note fits, as storing the settings requires. */
export function validRequestFormSettings(settings: RequestFormSettings) {
  const within = (value: number, { min, max }: { min: number; max: number }) => Number.isFinite(value) && value >= min && value <= max
  return (
    within(settings.minimumOrderPrice, REQUEST_FORM_LIMITS.minimumOrderPrice) &&
    within(settings.priceRoundingStep, REQUEST_FORM_LIMITS.priceRoundingStep) &&
    settings.priceNote.trim().length <= REQUEST_FORM_LIMITS.priceNoteLength
  )
}

/** The settings a workspace stored, over the defaults, so a setting added later starts at its default. */
export function storedRequestFormSettings(stored: Partial<RequestFormSettings> | undefined): RequestFormSettings {
  return { ...DEFAULT_REQUEST_FORM_SETTINGS, ...stored }
}

/** Where a workspace's public request form lives. */
export function requestFormPath(workspaceSlug: string) {
  return `/r/${encodeURIComponent(workspaceSlug)}`
}

/** A material the public form offers: what a requester needs to choose it and nothing the operator pays for it. */
export type RequestFormMaterial = { id: string; printType: PrintType; name: string; colourHex?: string }

export function requestFormMaterials(consumables: Consumable[], printTypes: PrintType[]): RequestFormMaterial[] {
  return printTypes.flatMap((printType) =>
    consumablesOfKind(consumables, printType).map((material) => ({
      id: material.id,
      printType,
      name: material.name,
      ...(material.kind === 'filament' && material.colour ? { colourHex: material.colour.hex } : {}),
    })),
  )
}

/** The model measurements a quote needs, as the asset worker measured the visitor's upload. */
export type QuoteGeometry = { volumeMm3: number; surfaceAreaMm2?: number; heightMm?: number }

export type QuoteInput = { printType: PrintType; materialId?: string; quantity: number; geometry: QuoteGeometry }

/** What a visitor asks a quote for: their measured upload and their choices. */
export type PublicQuoteRequest = Omit<QuoteInput, 'geometry'> & { uploadId: string }

/**
 * Bounds on what visitors may upload to a public form before any request exists. Uploads expire, so the workspace caps
 * hold at most a few hours of traffic; the per-visitor caps leave room to replace a model a few times.
 */
export const PUBLIC_UPLOAD_LIMITS = {
  /** Far past a printable model's mesh, well under a member's upload limit. */
  maxBytes: 200 * 1024 * 1024,
  /** How long a measured upload stays quotable, and attachable to a request, after it starts. */
  ttlMs: 2 * 60 * 60_000,
  perClient: { uploads: 10, windowMs: 10 * 60_000 },
  /** Uploads the workspace holds at once, finished or not, and their total size. */
  perWorkspace: { uploads: 100, bytes: 5 * 1024 * 1024 * 1024 },
} as const

/** Where visitors upload models to a public form, and the header each request carries the form page's token in. */
export const PUBLIC_UPLOAD_PATH = '/api/public-upload'
export const PUBLIC_FORM_TOKEN_HEADER = 'x-stlquest-form-token'

/** How long the token a form page hands its visitor authorises uploads: long enough to fill in the form at leisure. */
export const PUBLIC_FORM_TOKEN_TTL_MS = 6 * 60 * 60_000

/** What the asset worker measured of a visitor's finished upload. */
export type GuestUploadMeasurement = { dimensions: ModelDimensions; volumeMm3?: number; surfaceAreaMm2?: number }

/** A model a visitor uploaded to a public form, before any request exists; unmeasured while it is still arriving. */
export type GuestUpload = {
  id: string
  fileName: string
  bytes: number
  createdAt: number
  expiresAt: number
  measurement?: GuestUploadMeasurement
}

/** A visitor's measured upload, as the form shows it back. */
export type PublicModel = { fileName: string; dimensions: ModelDimensions }

export type PublicQuote = {
  currency: PriceCalculatorCurrency
  perCopy: number
  total: number
  /** Whether the total was raised to the workspace's minimum order price. */
  minimumApplied: boolean
}

/**
 * The estimate the public form shows: the request estimate's price for an unassigned print in the chosen material, each
 * copy rounded up to the workspace's step, and the order raised to its minimum. Undefined when the model gives no estimate.
 */
export function quotePublicRequest(
  workspace: {
    rates: PriceCalculatorSettings
    consumables: Consumable[]
    equipment: EquipmentItem[]
    form: Pick<RequestFormSettings, 'minimumOrderPrice' | 'priceRoundingStep'>
  },
  input: QuoteInput,
): PublicQuote | undefined {
  const estimate = automaticPrintEstimate(
    {
      printType: input.printType,
      modelVolumeMm3: input.geometry.volumeMm3,
      modelSurfaceAreaMm2: input.geometry.surfaceAreaMm2,
      modelHeightMm: input.geometry.heightMm,
    },
    workspace.rates,
  )
  if (!estimate) return undefined
  const quote = priceRequest(
    {
      rates: workspace.rates,
      consumables: workspace.consumables,
      equipment: workspace.equipment,
      material: consumablesOfKind(workspace.consumables, input.printType).find(({ id }) => id === input.materialId),
    },
    { ...estimate, printType: input.printType, quantity: 1 },
  )
  if (!quote) return undefined
  const { currency } = workspace.rates
  const perCopy = roundUpToStep(roundQuote(quote.result, currency).suggestedPrice, workspace.form.priceRoundingStep, currency)
  const quantity = Math.min(MAX_REQUEST_QUANTITY, Math.max(MIN_REQUEST_QUANTITY, Math.trunc(input.quantity)))
  const copies = toCurrency(perCopy * quantity, currency)
  const minimum = Math.max(0, workspace.form.minimumOrderPrice)
  return { currency, perCopy, total: Math.max(copies, minimum), minimumApplied: minimum > copies }
}

function roundUpToStep(price: number, step: number, currency: PriceCalculatorCurrency) {
  if (!(step > 0)) return price
  // Drops floating-point noise first, so 3 × 0.1 counts as 0.3 rather than rounding up to the next step.
  return toCurrency(Math.ceil(Math.round((price / step) * 1e6) / 1e6) * step, currency)
}

function toCurrency(value: number, currency: PriceCalculatorCurrency) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
