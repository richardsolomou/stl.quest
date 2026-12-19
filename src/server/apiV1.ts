import { apiMaterials, apiPrinters, apiRequest, apiRequestPage } from '../core/api'
import { modelFormat } from '../core/assetKeys'
import { InvalidMeshError } from '../core/mesh/stl'
import { MAX_UPLOAD_BYTES } from '../core/uploadLimits'
import { appPath } from '../basePath'
import { apiBodyKind, apiError, apiJson, apiParse, apiRoute, withApiModelUpload, type ApiContext, type ApiModelFile } from './api'
import {
  apiCopyMoveInputSchema,
  apiLinkRequestInputSchema,
  apiModelQuoteInputSchema,
  apiModelRequestInputSchema,
  apiRequestListQuerySchema,
  apiRequestQuoteInputSchema,
  type apiRequesterInputSchema,
} from './apiSchemas'
import { SourceTooLargeError } from './assets/queue'
import { serverMessages } from './locale'
import { logger } from './logger'
import { apiOpenApiDocument } from './openapi'
import { withRequestContext } from './requestContext'
import { resolveSourceImage } from './sourcePreview'
import { UploadRequestLimiter } from './uploadGuards'
import { createRequestFromModel } from './uploads'
import type { z } from 'zod'

/** Models sent whole are held in memory while they are read, so only a few may arrive at once in a workspace. */
const modelUploads = new UploadRequestLimiter(4, 2)

export const listPrinters = apiRoute('GET /api/v1/printers', 'read', async ({ service, identity }) =>
  Response.json({ data: apiPrinters(await service.inventory('printers', identity)) }),
)

export const listMaterials = apiRoute('GET /api/v1/materials', 'read', async ({ service, identity }) =>
  Response.json({ data: apiMaterials(await service.inventory('consumables', identity)) }),
)

export const listRequests = apiRoute('GET /api/v1/requests', 'read', async ({ service, identity }, { request }) => {
  const query = apiParse(apiRequestListQuerySchema, Object.fromEntries(new URL(request.url).searchParams))
  const { requests } = await service.listRequests(identity, false, { archived: query.archived })
  return Response.json(apiRequestPage(requests, query))
})

export const getRequest = apiRoute('GET /api/v1/requests/{id}', 'read', async ({ service, identity }, { params }) =>
  Response.json(apiRequest(await service.listedRequest(params.id, identity))),
)

export const createRequest = apiRoute('POST /api/v1/requests', 'write', async (context, { request }) => {
  const id = apiBodyKind(request) === 'json' ? await createLinkedRequest(context, request) : await createModelRequest(context, request)
  return Response.json(apiRequest(await context.service.listedRequest(id, context.identity)), {
    status: 201,
    headers: { location: appPath(`/api/v1/requests/${encodeURIComponent(id)}`) },
  })
})

async function createLinkedRequest({ service, identity }: ApiContext, request: Request) {
  const { printType, requester, ...fields } = await apiJson(request, apiLinkRequestInputSchema)
  return await service.createLinkedRequest(
    {
      ...fields,
      requestedPrintType: printType,
      requester: serviceRequester(requester),
      sourceImageUrl: await resolveSourceImage(fields.sourceUrl),
    },
    identity,
  )
}

async function createModelRequest(context: ApiContext, request: Request) {
  return await withModelUploadSlot(context, () =>
    withApiModelUpload(request, 'request', apiModelRequestInputSchema, MAX_UPLOAD_BYTES, async ({ file, fields }) => {
      if (!modelFormat(file.name)) throw new Response(serverMessages().server.publicUpload.unsupported, { status: 415 })
      const { printType, requester, ...rest } = fields
      return await createRequestFromModel(context, file, {
        ...rest,
        requestedPrintType: printType,
        requester: serviceRequester(requester),
      })
    }),
  )
}

function serviceRequester(requester: z.output<typeof apiRequesterInputSchema>) {
  return requester.kind === 'member' ? { kind: 'member' as const, userId: requester.id } : requester
}

export const moveCopies = apiRoute(
  'POST /api/v1/requests/{id}/copies:move',
  'write',
  async ({ service, identity }, { request, params }) => {
    const move = await apiJson(request, apiCopyMoveInputSchema)
    await service.moveCopies({ id: params.id, ...move }, identity)
    return Response.json(apiRequest(await service.listedRequest(params.id, identity)))
  },
)

// A quote changes nothing, so a read-only token may ask for one.
export const createQuote = apiRoute('POST /api/v1/quotes', 'read', async (context, { request }) => {
  if (apiBodyKind(request) === 'json') {
    const { requestId } = await apiJson(request, apiRequestQuoteInputSchema)
    return Response.json(await context.service.quote({ requestId }, context.identity))
  }
  return await withModelUploadSlot(context, () =>
    withApiModelUpload(request, 'quote', apiModelQuoteInputSchema, MAX_UPLOAD_BYTES, async ({ file, fields }) => {
      if (!modelFormat(file.name)) throw new Response(serverMessages().server.publicUpload.unsupported, { status: 415 })
      const measured = await measureModel(context, file)
      if (measured.modelVolumeMm3 === undefined) throw new Response(serverMessages().server.api.noEstimate, { status: 422 })
      const { modelVolumeMm3, modelSurfaceAreaMm2, modelDimensions } = measured
      return Response.json(
        await context.service.quote({ ...fields, model: { modelVolumeMm3, modelSurfaceAreaMm2, modelDimensions } }, context.identity),
      )
    }),
  )
})

/** Measures a model in the asset worker, as a public form's upload is, without storing it anywhere. */
async function measureModel({ assetQueue }: ApiContext, file: ApiModelFile) {
  const messages = serverMessages().server
  try {
    return await assetQueue.measureModel(file.size, async () => new Uint8Array(await file.blob.arrayBuffer()))
  } catch (error) {
    if (error instanceof SourceTooLargeError)
      throw new Response(messages.api.modelTooLarge(MAX_UPLOAD_BYTES / 1024 / 1024), { status: 413 })
    if (!(error instanceof InvalidMeshError))
      logger.error({ err: error, event: 'api_model_measure_failed', outcome: 'error' }, 'API model could not be measured')
    throw new Response(messages.publicUpload.unreadable, { status: 422 })
  }
}

async function withModelUploadSlot<T>({ workspace }: ApiContext, work: () => Promise<T>) {
  const release = modelUploads.enter(workspace.id)
  if (!release) throw new Response(serverMessages().server.api.uploadsBusy, { status: 429 })
  try {
    return await work()
  } finally {
    release()
  }
}

/** The OpenAPI 3.1 document of v1. It describes the API and holds no workspace data, so it needs no token. */
export const openApiDocument = ({ request }: { request: Request }) =>
  withRequestContext(request, async () => Response.json(apiOpenApiDocument()))

const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
type ApiEndpointHandler = (context: { request: Request; params?: Record<string, string> }) => Promise<Response>

/** An endpoint's handlers, with every other method refused in the API's error shape rather than with the app's page. */
export function apiHandlers(handlers: Partial<Record<(typeof API_METHODS)[number], ApiEndpointHandler>>) {
  const allow = API_METHODS.filter((method) => handlers[method]).join(', ')
  const notAllowed: ApiEndpointHandler = ({ request }) =>
    withRequestContext(request, async () => apiError('method_not_allowed', serverMessages().server.api.methodNotAllowed, { allow }))
  return Object.fromEntries(API_METHODS.map((method) => [method, handlers[method] ?? notAllowed]))
}

/** Any other v1 path answers in the API's error shape rather than with the app's page. */
export const apiNotFound = ({ request }: { request: Request }) =>
  withRequestContext(request, async () => apiError('not_found', serverMessages().server.api.notFound))

/** The handlers of a request's actions, such as `copies:move`; an action that does not exist is a path that does not. */
export function requestActionHandlers(action: string, handlers: Partial<Record<(typeof API_METHODS)[number], ApiEndpointHandler>>) {
  const known = apiHandlers(handlers)
  return Object.fromEntries(
    API_METHODS.map((method) => [
      method,
      (context: { request: Request; params: Record<string, string> }) =>
        context.params.action === action ? known[method](context) : apiNotFound(context),
    ]),
  )
}
