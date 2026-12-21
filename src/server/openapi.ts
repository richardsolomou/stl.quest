import { z } from 'zod'
import { API_ERROR_CODES, type ApiErrorCode } from '../core/api'
import { MAX_UPLOAD_BYTES } from '../core/uploadLimits'
import { appPath } from '../basePath'
import {
  apiCopyMoveInputSchema,
  apiErrorSchema,
  apiEstimateFailureInputSchema,
  apiEstimateJobSchema,
  apiEstimateResultInputSchema,
  apiEstimateSchema,
  apiLinkRequestInputSchema,
  apiMaterialSchema,
  apiModelQuoteInputSchema,
  apiModelRequestInputSchema,
  apiPrinterSchema,
  apiQuoteSchema,
  apiRequestListQuerySchema,
  apiRequestPageSchema,
  apiRequestQuoteInputSchema,
  apiRequestSchema,
} from './apiSchemas'

type JsonSchema = Record<string, unknown>

/** A schema as JSON Schema 2020-12, the dialect OpenAPI 3.1 uses, without the `$schema` line each component would repeat. */
function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { target: 'draft-2020-12', io, unrepresentable: 'any' }) as JsonSchema
  return rest
}

const components = {
  Request: jsonSchema(apiRequestSchema, 'output'),
  RequestPage: jsonSchema(apiRequestPageSchema, 'output'),
  Printer: jsonSchema(apiPrinterSchema, 'output'),
  Material: jsonSchema(apiMaterialSchema, 'output'),
  Quote: jsonSchema(apiQuoteSchema, 'output'),
  Error: jsonSchema(apiErrorSchema, 'output'),
  LinkRequestInput: jsonSchema(apiLinkRequestInputSchema, 'input'),
  ModelRequestInput: jsonSchema(apiModelRequestInputSchema, 'input'),
  CopyMoveInput: jsonSchema(apiCopyMoveInputSchema, 'input'),
  RequestQuoteInput: jsonSchema(apiRequestQuoteInputSchema, 'input'),
  ModelQuoteInput: jsonSchema(apiModelQuoteInputSchema, 'input'),
  EstimateJob: jsonSchema(apiEstimateJobSchema, 'output'),
  Estimate: jsonSchema(apiEstimateSchema, 'output'),
  EstimateResultInput: jsonSchema(apiEstimateResultInputSchema, 'input'),
  EstimateFailureInput: jsonSchema(apiEstimateFailureInputSchema, 'input'),
}
type Component = keyof typeof components

const ref = (name: Component) => ({ $ref: `#/components/schemas/${name}` })
const json = (name: Component) => ({ 'application/json': { schema: ref(name) } })
const list = (name: Component) => ({
  'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: ref(name) } }, required: ['data'] } },
})

/** A multipart body: the model in `file`, and the other fields as JSON in the part named `field`. */
function modelUpload(field: string, input: Component) {
  return {
    'multipart/form-data': {
      schema: {
        type: 'object',
        properties: {
          file: {
            type: 'string',
            contentMediaType: 'application/octet-stream',
            description: `An .stl, .3mf, .obj, .step, or .stp model of up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`,
          },
          [field]: ref(input),
        },
        required: ['file', field],
      },
      encoding: { [field]: { contentType: 'application/json' } },
    },
  }
}

const ERROR_MEANINGS: Record<ApiErrorCode, string> = {
  invalid_request: 'The request is malformed or a field is invalid.',
  unauthorized: 'The token is missing, unknown, or revoked.',
  forbidden:
    'A read-only token called an endpoint that changes things, a slicer worker token called any other endpoint, or another token called a slicer worker endpoint.',
  not_found: 'The endpoint, or what it names, does not exist in the token’s workspace.',
  method_not_allowed: 'The endpoint does not take that method.',
  conflict:
    'The request cannot be done as things stand: a quote before pricing is saved, a move of more copies than a stage holds, or an estimate for a claim that finished, ran out, or whose model or preset changed.',
  payload_too_large:
    'The model is over the upload limit, the workspace’s storage or the server’s free disk space, or a JSON body is over 64 KB.',
  unsupported_media_type: 'The body is not JSON or multipart/form-data, or the model is not .stl, .3mf, .obj, .step, or .stp.',
  unprocessable: 'The model cannot be read, or the print has no estimate to price.',
  rate_limited: 'The token made too many requests this minute, too many models arrive at once, or a STEP model waited too long to convert.',
  internal: 'Something went wrong in STL Quest.',
  unavailable: 'Storage is not ready, or uploads are paused while it moves.',
}

function responses(success: Record<string, unknown>, codes: ApiErrorCode[]) {
  const errors = Object.fromEntries(
    (['unauthorized', ...codes, 'rate_limited', 'internal'] as ApiErrorCode[]).map((code) => [
      String(API_ERROR_CODES[code]),
      { description: `\`${code}\`: ${ERROR_MEANINGS[code]}`, content: json('Error') },
    ]),
  )
  return { ...success, ...errors }
}

const idParameter = { name: 'id', in: 'path', required: true, schema: { type: 'string' } }

function queryParameters(schema: z.ZodObject) {
  return Object.entries(schema.shape).map(([name, field]) => {
    const { description, ...fieldSchema } = jsonSchema(field as z.ZodType, 'input')
    return { name, in: 'query', required: false, schema: fieldSchema, ...(description ? { description } : {}) }
  })
}

/** The OpenAPI 3.1 document of every v1 endpoint, generated from the schemas the endpoints check their input with. */
export function apiOpenApiDocument() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'STL Quest API',
      version: '1',
      description:
        'Work with one STL Quest workspace from a script, a website, or an agent. Send a token from Settings → API as a Bearer token.',
    },
    servers: [{ url: appPath('') || '/' }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'A token from Settings → API; it starts with `stlq_api_`, or `stlq_slicer_` for a slicer worker.',
        },
      },
      schemas: components,
    },
    paths: {
      '/api/v1/requests': {
        get: {
          operationId: 'listRequests',
          summary: 'List requests, newest first',
          parameters: queryParameters(apiRequestListQuerySchema),
          responses: responses({ 200: { description: 'One page of requests.', content: json('RequestPage') } }, ['invalid_request']),
        },
        post: {
          operationId: 'createRequest',
          summary: 'Create a request from a link, or with its model',
          description: 'Needs a read and write token. Send JSON for a link, or multipart/form-data with the model.',
          requestBody: { required: true, content: { ...json('LinkRequestInput'), ...modelUpload('request', 'ModelRequestInput') } },
          responses: responses({ 201: { description: 'The new request.', content: json('Request') } }, [
            'invalid_request',
            'forbidden',
            'not_found',
            'payload_too_large',
            'unsupported_media_type',
            'unavailable',
          ]),
        },
      },
      '/api/v1/requests/{id}': {
        get: {
          operationId: 'getRequest',
          summary: 'Read a request with its copies per stage, printer, and estimate',
          parameters: [idParameter],
          responses: responses({ 200: { description: 'The request.', content: json('Request') } }, ['not_found']),
        },
      },
      '/api/v1/requests/{id}/copies:move': {
        post: {
          operationId: 'moveCopies',
          summary: 'Move copies of a request from one stage to another',
          description: 'Needs a read and write token.',
          parameters: [idParameter],
          requestBody: { required: true, content: json('CopyMoveInput') },
          responses: responses({ 200: { description: 'The request after the move.', content: json('Request') } }, [
            'invalid_request',
            'forbidden',
            'not_found',
            'conflict',
            'payload_too_large',
            'unsupported_media_type',
          ]),
        },
      },
      '/api/v1/quotes': {
        post: {
          operationId: 'createQuote',
          summary: 'Price an existing request or a model without creating a request',
          description: 'Send JSON with a request ID, or multipart/form-data with a model. Nothing is stored.',
          requestBody: { required: true, content: { ...json('RequestQuoteInput'), ...modelUpload('quote', 'ModelQuoteInput') } },
          responses: responses({ 200: { description: 'The quote.', content: json('Quote') } }, [
            'invalid_request',
            'not_found',
            'conflict',
            'payload_too_large',
            'unsupported_media_type',
            'unprocessable',
          ]),
        },
      },
      '/api/v1/printers': {
        get: {
          operationId: 'listPrinters',
          summary: 'List the printers in use',
          responses: responses({ 200: { description: 'The printers, in the workspace’s order.', content: list('Printer') } }, []),
        },
      },
      '/api/v1/materials': {
        get: {
          operationId: 'listMaterials',
          summary: 'List the filaments and resins in use',
          responses: responses(
            { 200: { description: 'Filaments, then resins, each in the workspace’s order.', content: list('Material') } },
            [],
          ),
        },
      },
      '/api/v1/estimate-jobs': {
        post: {
          operationId: 'claimEstimateJob',
          summary: 'Claim the next request for a slicer worker to estimate',
          description:
            'Needs a slicer worker token. While slicer quotes are on, first claims a visitor’s upload to the public form that waits on its estimate; otherwise claims the newest open request whose slicer estimate is missing or stale. Either comes with the quoting preset to slice it with. Answers 204 when there is nothing to estimate.',
          responses: responses(
            {
              201: { description: 'The claim.', content: json('EstimateJob') },
              204: { description: 'Nothing needs estimating; ask again later.' },
            },
            ['forbidden'],
          ),
        },
      },
      '/api/v1/estimate-jobs/{id}/model': {
        get: {
          operationId: 'getEstimateModel',
          summary: 'Fetch a claimed model',
          description: 'Needs a slicer worker token, and the claim’s lease must still hold. An STL or OBJ model.',
          parameters: [idParameter],
          responses: responses(
            {
              200: {
                description: 'The model.',
                content: {
                  'model/stl': { schema: { type: 'string', contentMediaType: 'model/stl' } },
                  'model/obj': { schema: { type: 'string' } },
                },
              },
            },
            ['forbidden', 'not_found', 'conflict'],
          ),
        },
      },
      '/api/v1/estimate-jobs/{id}/result': {
        post: {
          operationId: 'postEstimateResult',
          summary: 'Post what the engine estimated for a claim',
          description: 'Needs a slicer worker token. Estimates only: never send print files.',
          parameters: [idParameter],
          requestBody: { required: true, content: json('EstimateResultInput') },
          responses: responses({ 200: { description: 'The stored estimate.', content: json('Estimate') } }, [
            'invalid_request',
            'forbidden',
            'not_found',
            'conflict',
            'payload_too_large',
            'unsupported_media_type',
          ]),
        },
      },
      '/api/v1/estimate-jobs/{id}/failure': {
        post: {
          operationId: 'postEstimateFailure',
          summary: 'Post why a claim could not be estimated',
          description: 'Needs a slicer worker token. A failure is final until the request’s model or preset changes.',
          parameters: [idParameter],
          requestBody: { required: true, content: json('EstimateFailureInput') },
          responses: responses({ 200: { description: 'The stored failure.', content: json('Estimate') } }, [
            'invalid_request',
            'forbidden',
            'not_found',
            'conflict',
            'payload_too_large',
            'unsupported_media_type',
          ]),
        },
      },
      '/api/v1/openapi.json': {
        get: {
          operationId: 'getOpenApiDocument',
          summary: 'This document',
          security: [],
          responses: { 200: { description: 'The OpenAPI 3.1 document.', content: { 'application/json': { schema: { type: 'object' } } } } },
        },
      },
    },
  }
}
