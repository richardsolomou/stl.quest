import { consumablesOfKind, type Consumable } from './consumables'
import type { EquipmentItem } from './equipment'
import {
  PRICE_CALCULATOR_SETTING,
  priceRequest,
  roundQuote,
  roundToCurrency,
  type PriceCalculatorCurrency,
  type PriceCalculatorSettings,
} from './priceCalculator'
import { automaticPrintEstimate } from './printEstimates'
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
  /** The form's buttons and highlights as `#rrggbb`, in both themes; empty keeps the application's own. */
  accentColor: string
  /** The sites that may show the form in a frame, as origins such as `https://shop.example`; none keeps it unframeable. */
  embedOrigins: string[]
}

export const DEFAULT_REQUEST_FORM_SETTINGS: RequestFormSettings = {
  enabled: false,
  showPrices: false,
  minimumOrderPrice: 0,
  priceRoundingStep: 0,
  priceNote: '',
  accentColor: '',
  embedOrigins: [],
}

export const REQUEST_FORM_LIMITS = {
  minimumOrderPrice: { min: 0, max: 100_000 },
  priceRoundingStep: { min: 0, max: 10_000 },
  priceNoteLength: 200,
  embedOrigins: 20,
  embedOriginLength: 200,
} as const

/** Whether every amount is within its limits and the note fits, as storing the settings requires. */
export function validRequestFormSettings(settings: RequestFormSettings) {
  const within = (value: number, { min, max }: { min: number; max: number }) => Number.isFinite(value) && value >= min && value <= max
  return (
    within(settings.minimumOrderPrice, REQUEST_FORM_LIMITS.minimumOrderPrice) &&
    within(settings.priceRoundingStep, REQUEST_FORM_LIMITS.priceRoundingStep) &&
    settings.priceNote.trim().length <= REQUEST_FORM_LIMITS.priceNoteLength &&
    validAccentColor(settings.accentColor) &&
    validEmbedOrigins(settings.embedOrigins)
  )
}

/** Whether `value` can be stored as the form's accent: `#rrggbb`, or empty for the application's own. */
export function validAccentColor(value: string) {
  return value === '' || /^#[0-9a-f]{6}$/i.test(value)
}

/** Whether `origins` can be stored as the sites that may frame the form: few enough, distinct, and each already an origin. */
export function validEmbedOrigins(origins: string[]) {
  return (
    origins.length <= REQUEST_FORM_LIMITS.embedOrigins &&
    new Set(origins).size === origins.length &&
    origins.every((origin) => embedOrigin(origin) === origin)
  )
}

// A host the framing policy can name: letters, digits and hyphens between dots, as a URL writes it after punycode. This
// refuses what URL hosts allow but a policy reads as syntax, such as `*`, `;` and `,`, and bracketed IPv6.
const POLICY_HOST = /^[a-z\d-]+(\.[a-z\d-]+)*$/

/**
 * The origin a site shows the form from, as the framing policy names it, from what an operator typed: a whole URL or a
 * bare host. Undefined for anything a browser could not frame from, such as a path-only value or a non-web scheme.
 */
export function embedOrigin(value: string): string | undefined {
  const typed = value.trim()
  if (!typed || typed.length > REQUEST_FORM_LIMITS.embedOriginLength || typed.startsWith('/')) return undefined
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`
  if (!URL.canParse(withScheme)) return undefined
  const url = new URL(withScheme)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !POLICY_HOST.test(url.hostname))
    return undefined
  return url.origin
}

/** The text colour that reads on `accentColor`: near-black on a light accent, white on a dark one. */
export function accentForeground(accentColor: string) {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(accentColor.slice(start, start + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  // The luminance where white and #17181a contrast equally with the accent.
  return luminance > 0.2 ? '#17181a' : '#ffffff'
}

/** The message the framed form posts to its host page each time its height changes. */
export const EMBED_HEIGHT_MESSAGE = 'stlquest:request-form-height'

/**
 * `value` as a JavaScript string literal that stays inside an inline `<script>`: JSON, with `<`, `>` and `/` escaped so no
 * `</script>` can end the element, and the two line separators older parsers end a string at.
 */
export function scriptLiteral(value: string) {
  return JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * The HTML an operator pastes into their own site: a frame of the form and a script that sizes it to the form's height,
 * trusting only messages from the form's own origin and frame.
 */
export function embedSnippet(formUrl: string, title: string) {
  const { origin } = new URL(formUrl)
  // `?embed=1` makes the page fit the frame and report its height (`src/routes/r.$slug.tsx`).
  const src = `${formUrl}?embed=1`
  const attribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  return [
    `<iframe src="${attribute(src)}" title="${attribute(title)}" loading="lazy" style="display:block;width:100%;max-width:560px;height:640px;border:0"></iframe>`,
    `<script>addEventListener("message",function(e){if(e.origin!==${scriptLiteral(origin)}||!e.data||e.data.type!==${scriptLiteral(EMBED_HEIGHT_MESSAGE)})return;for(var f of document.querySelectorAll("iframe"))if(f.contentWindow===e.source)f.style.height=Math.ceil(e.data.height)+"px"})</script>`,
  ].join('\n')
}

/** The settings a workspace stored, over the defaults, so a setting added later starts at its default. */
export function storedRequestFormSettings(stored: Partial<RequestFormSettings> | undefined): RequestFormSettings {
  return { ...DEFAULT_REQUEST_FORM_SETTINGS, ...stored }
}

/**
 * The workspace's request form while it quotes visitors, or undefined: closed, prices hidden, or rates never saved, since
 * the defaults would quote work nobody priced. Every public form path answers a workspace without one as one that does
 * not exist.
 */
export async function quotingRequestForm(settings: { getSetting<T>(key: string): Promise<T | undefined> }) {
  const form = storedRequestFormSettings(await settings.getSetting<Partial<RequestFormSettings>>(REQUEST_FORM_SETTING))
  if (!form.enabled || !form.showPrices) return undefined
  return (await settings.getSetting(PRICE_CALCULATOR_SETTING)) === undefined ? undefined : form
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
  /** How long an upload waits to be measured once its last byte arrives, and then stays quotable and attachable to a request. */
  ttlMs: 2 * 60 * 60_000,
  /**
   * How long an upload still arriving waits for its next chunk before it expires, so a visitor who stops sending holds
   * none of the workspace's allowance for long. A chunk is 32 MB: this leaves room for a slow connection.
   */
  idleMs: 15 * 60_000,
  /** Uploads one visitor address may start in a window, and may hold at once in one workspace. */
  perClient: { uploads: 10, windowMs: 10 * 60_000, held: 3 },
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

/** Why a workspace refused to hold another guest upload: its own caps, or the visitor's share of them. */
export type GuestUploadReservation = 'reserved' | 'workspaceFull' | 'clientFull'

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
  const copies = roundToCurrency(perCopy * input.quantity, currency)
  const minimum = workspace.form.minimumOrderPrice
  return { currency, perCopy, total: Math.max(copies, minimum), minimumApplied: minimum > copies }
}

function roundUpToStep(price: number, step: number, currency: PriceCalculatorCurrency) {
  if (!(step > 0)) return price
  // Drops floating-point noise first, so 3 × 0.1 counts as 0.3 rather than rounding up to the next step.
  return roundToCurrency(Math.ceil(Math.round((price / step) * 1e6) / 1e6) * step, currency)
}
