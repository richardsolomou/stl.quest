import { z } from 'zod'
import { API_ERROR_CODES, API_PAGE, API_STAGES } from '../core/api'
import { PRICE_CALCULATOR_CURRENCIES } from '../core/priceCalculator'
import {
  MAX_REQUEST_NAME_LENGTH,
  MAX_REQUEST_NOTES_LENGTH,
  MAX_REQUEST_QUANTITY,
  MAX_REQUEST_SOURCE_URL_LENGTH,
  MIN_REQUEST_QUANTITY,
  validSourceUrl,
} from '../core/request'
import { SLICER_ENGINES } from '../core/quotingPresets'
import {
  ESTIMATE_FAILURE_CODES,
  MAX_ENGINE_VERSION_LENGTH,
  MAX_ESTIMATE_FAILURE_DETAIL_LENGTH,
  MAX_ESTIMATE_GRAMS,
  MAX_ESTIMATE_SECONDS,
} from '../core/slicerEstimates'
import { PRINT_TYPES } from '../core/types'
import { requestContactSchema } from './schemas'

// The schemas the v1 endpoints check what they receive against, and describe what they answer with. The OpenAPI document
// is generated from these, so the document and the checks cannot drift apart.

const id = z.string().min(1).max(100)
const stage = z.enum(API_STAGES).describe('A board stage, in board order.')
const printType = z.enum(PRINT_TYPES)
const quantity = z.number().int().min(MIN_REQUEST_QUANTITY).max(MAX_REQUEST_QUANTITY)
const sourceUrl = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REQUEST_SOURCE_URL_LENGTH)
  .refine(validSourceUrl, 'source URL must be an http(s) link')
  .describe('An http(s) link to the model, such as its page on a model site.')
const materialId = id.describe('A material from `GET /api/v1/materials` of the print type; without one, the first of its kind.')

export const apiRequesterInputSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('member'), id: id.describe('The member’s user ID, as a request’s `requester.id` shows it.') }),
    requestContactSchema.extend({ kind: z.literal('contact') }),
  ])
  .describe('Who the print is for: a workspace member, or a contact without an account.')

const requestFields = {
  name: z.string().trim().min(1).max(MAX_REQUEST_NAME_LENGTH),
  quantity,
  notes: z.string().trim().max(MAX_REQUEST_NOTES_LENGTH).optional(),
  printType,
  materialId: materialId.optional(),
  requester: apiRequesterInputSchema,
}

/** A request saved from a link, sent as JSON. */
export const apiLinkRequestInputSchema = z.object({ ...requestFields, sourceUrl })

/** The `request` part of a request sent with its model as multipart/form-data. */
export const apiModelRequestInputSchema = z.object({ ...requestFields, sourceUrl: sourceUrl.optional() })

const booleanQuery = z.enum(['true', 'false']).transform((value) => value === 'true')

export const apiRequestListQuerySchema = z.object({
  stage: stage.optional().describe('Only requests with at least one copy in this stage.'),
  archived: booleanQuery.default(false).describe('`true` lists only archived requests; otherwise they are left out.'),
  limit: z.coerce.number().int().min(1).max(API_PAGE.maxLimit).default(API_PAGE.defaultLimit),
  offset: z.coerce.number().int().min(0).default(0),
})

export const apiCopyMoveInputSchema = z.object({ from: stage, to: stage, count: z.number().int().min(1).max(MAX_REQUEST_QUANTITY) })

/** A quote for an existing request, sent as JSON. */
export const apiRequestQuoteInputSchema = z.object({ requestId: id })

/** The `quote` part of a quote for a model sent as multipart/form-data. */
export const apiModelQuoteInputSchema = z.object({ printType, materialId: materialId.optional(), quantity: quantity.default(1) })

const dateTime = z.iso.datetime()
const estimate = z.object({
  material: z.number().describe('Grams of filament or millilitres of resin for one copy.'),
  materialUnit: z.enum(['g', 'ml']),
  printMinutes: z.number().describe('Print time for one copy.'),
})

export const apiRequestSchema = z.object({
  id,
  number: z.number().int(),
  tag: z.string().describe('How the request is named outside STL Quest, such as `SQ-42`.'),
  name: z.string(),
  quantity,
  notes: z.string().optional(),
  sourceUrl: z.string().optional(),
  hasModel: z.boolean(),
  printType: printType.optional(),
  printer: z.object({ id, name: z.string() }).nullable(),
  material: z.object({ id }).nullable().describe('The material it names; null means the first of its print type.'),
  requester: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('member'), id, name: z.string() }),
    z.object({ kind: z.literal('contact'), name: z.string(), email: z.string() }),
  ]),
  stages: z
    .object(
      Object.fromEntries(API_STAGES.map((stageId) => [stageId, z.number().int().min(0)])) as Record<
        (typeof API_STAGES)[number],
        z.ZodNumber
      >,
    )
    .describe('How many of its copies are in each stage, as a webhook’s request carries them.'),
  estimate: estimate.nullable().describe('One copy’s estimate, the admin’s adjustments included; null until it is known.'),
  archivedAt: dateTime.nullable().describe('When it was archived; null while it is on the board.'),
  createdAt: dateTime,
  updatedAt: dateTime,
})

export const apiRequestPageSchema = z.object({
  data: z.array(apiRequestSchema),
  total: z.number().int().describe('How many requests match the filter, across every page.'),
})

export const apiPrinterSchema = z.object({
  id,
  name: z.string(),
  printType,
  buildVolume: z.object({ widthMm: z.number(), depthMm: z.number(), heightMm: z.number() }).optional(),
})

export const apiMaterialSchema = z.object({
  id,
  kind: printType,
  name: z.string(),
  colour: z.object({ name: z.string(), hex: z.string() }).optional(),
})

const money = z.object({ cost: z.number().describe('What it costs to make.'), price: z.number().describe('The suggested price.') })

export const apiQuoteSchema = z.object({
  currency: z.enum(PRICE_CALCULATOR_CURRENCIES),
  printType,
  quantity,
  printer: z
    .object({ id })
    .nullable()
    .describe('The printer it is priced on: the request’s, or the one a new request with this model would be given now.'),
  material: z.object({ id }).nullable().describe('The material it is priced in; null when a typical price stands in.'),
  estimate,
  perCopy: money,
  total: money,
})

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.enum(Object.keys(API_ERROR_CODES) as [keyof typeof API_ERROR_CODES, ...(keyof typeof API_ERROR_CODES)[]]),
    message: z.string(),
  }),
})

/**
 * A slicer worker's claim on a request, or on a visitor's upload to the public form while slicer quotes are on: the model
 * to fetch and the profiles to slice it with, while the lease holds.
 */
export const apiEstimateJobSchema = z.object({
  id: z.string().describe('The claim’s ID; a result or failure names it, and a newer claim on the same request replaces it.'),
  attempt: z.number().int().min(1).describe('How many claims in a row this model and preset have had.'),
  leaseExpiresAt: dateTime.describe('Post a result or failure before this, or another claim may take the request over.'),
  model: z.object({
    format: z.enum(['stl', 'obj']),
    url: z.string().describe('Where to GET the model while the lease holds.'),
  }),
  preset: z.object({
    id,
    name: z.string(),
    engine: z.enum(SLICER_ENGINES),
    digest: z.string().describe('The SHA-256 of the engine and profiles; post it back with the result.'),
    profiles: z
      .object({
        machine: z.record(z.string(), z.unknown()),
        process: z.record(z.string(), z.unknown()),
        filament: z.record(z.string(), z.unknown()),
      })
      .describe('The profiles as the operator exported them; resolve any `inherits` against the engine’s own profiles.'),
  }),
})

export const apiEstimateResultInputSchema = z.object({
  seconds: z.number().positive().max(MAX_ESTIMATE_SECONDS).describe('The engine’s estimated print time for one copy.'),
  grams: z.number().nonnegative().max(MAX_ESTIMATE_GRAMS).describe('The engine’s estimated filament for one copy, all filaments together.'),
  engineVersion: z.string().trim().min(1).max(MAX_ENGINE_VERSION_LENGTH),
  presetDigest: z.string().min(1).max(100).describe('The digest of the preset the claim returned.'),
})

export const apiEstimateFailureInputSchema = z.object({
  code: z.enum(ESTIMATE_FAILURE_CODES),
  detail: z
    .string()
    .trim()
    .max(MAX_ESTIMATE_FAILURE_DETAIL_LENGTH)
    .optional()
    .describe('A short reason for the operator, such as the engine’s last error line. Never the model’s file name.'),
  engineVersion: z.string().trim().min(1).max(MAX_ENGINE_VERSION_LENGTH).optional(),
})

/** What a stored estimate answers a worker's result or failure with. */
export const apiEstimateSchema = z.object({
  id: z.string(),
  status: z.enum(['done', 'failed']),
  seconds: z.number().optional(),
  grams: z.number().optional(),
  failureCode: z.enum([...ESTIMATE_FAILURE_CODES, 'abandoned']).optional(),
})
