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
} from './apiSchemas'
import { AssetMemoryBusyError, SourceTooLargeError, TessellationBusyError } from './assets/queue'
import { serverMessages } from './locale'
import { logger } from './logger'
import * as operations from './apiOperations'
import { apiOpenApiDocument } from './openapi'
import { withRequestContext } from './requestContext'
import { UploadRequestLimiter } from './uploadGuards'
import { createRequestFromModel } from './uploads'

/** Each model streams to disk and is measured or staged, so only a few may arrive at once in a workspace. */
const modelUploads = new UploadRequestLimiter(4, 2)

export const listPrinters = apiRoute('GET /api/v1/printers', 'read', async (context) =>
  Response.json(await operations.listPrinters(context)),
)

export const listMaterials = apiRoute('GET /api/v1/materials', 'read', async (context) =>
  Response.json(await operations.listMaterials(context)),
)

export const listRequests = apiRoute('GET /api/v1/requests', 'read', async (context, { request }) => {
  const query = apiParse(apiRequestListQuerySchema, Object.fromEntries(new URL(request.url).searchParams))
  return Response.json(await operations.listRequests(context, query))
})

export const getRequest = apiRoute('GET /api/v1/requests/{id}', 'read', async (context, { params }) =>
  Response.json(await operations.getRequest(context, params.id)),
)

export const createRequest = apiRoute('POST /api/v1/requests', 'write', async (context, { request }) => {
  const created =
    apiBodyKind(request) === 'json'
      ? await operations.createLinkedRequest(context, await apiJson(request, apiLinkRequestInputSchema))
      : await operations.getRequest(context, await createModelRequest(context, request))
  return Response.json(created, {
    status: 201,
    headers: { location: appPath(`/api/v1/requests/${encodeURIComponent(created.id)}`) },
  })
})

async function createModelRequest(context: ApiContext, request: Request) {
  return await withModelUploadSlot(context, () =>
    withApiModelUpload(request, 'request', apiModelRequestInputSchema, MAX_UPLOAD_BYTES, async ({ file, fields }) => {
      if (!modelFormat(file.name)) throw new Response(serverMessages().server.publicUpload.unsupported, { status: 415 })
      const { printType, requester, ...rest } = fields
      return await createRequestFromModel(context, file, {
        ...rest,
        requestedPrintType: printType,
        requester: operations.serviceRequester(requester),
      })
    }),
  )
}

export const moveCopies = apiRoute('POST /api/v1/requests/{id}/copies:move', 'write', async (context, { request, params }) =>
  Response.json(await operations.moveCopies(context, params.id, await apiJson(request, apiCopyMoveInputSchema))),
)

// A quote changes nothing, so a read-only token may ask for one.
export const createQuote = apiRoute('POST /api/v1/quotes', 'read', async (context, { request }) => {
  if (apiBodyKind(request) === 'json') {
    const { requestId } = await apiJson(request, apiRequestQuoteInputSchema)
    return Response.json(await operations.quoteRequest(context, requestId))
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
    return await assetQueue.measureModel(file.name, file.size, async () => new Uint8Array(await file.blob.arrayBuffer()))
  } catch (error) {
    if (error instanceof TessellationBusyError) throw new Response(messages.publicUpload.conversionsBusy, { status: 429 })
    if (error instanceof AssetMemoryBusyError) throw new Response(messages.publicUpload.processingBusy, { status: 429 })
    if (error instanceof SourceTooLargeError)
      throw new Response(messages.api.modelTooLarge(Math.floor(Math.min(error.maxSourceBytes, MAX_UPLOAD_BYTES) / 1024 / 1024)), {
        status: 413,
      })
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
  return actionHandlers({ [action]: handlers })
}

/** The handlers of each action under one path parameter named `action`; an action that does not exist is a path that does not. */
export function actionHandlers(actions: Record<string, Partial<Record<(typeof API_METHODS)[number], ApiEndpointHandler>>>) {
  const known = new Map(Object.entries(actions).map(([action, handlers]) => [action, apiHandlers(handlers)]))
  return Object.fromEntries(
    API_METHODS.map((method) => [
      method,
      (context: { request: Request; params: Record<string, string> }) =>
        known.get(context.params.action)?.[method](context) ?? apiNotFound(context),
    ]),
  )
}
