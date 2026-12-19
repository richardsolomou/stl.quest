import { apiMaterials, apiPrinters } from '../core/api'
import { apiError, apiRoute } from './api'
import { serverMessages } from './locale'
import { withRequestContext } from './requestContext'

export const listPrinters = apiRoute('GET /api/v1/printers', 'read', async ({ service, identity }) =>
  Response.json({ data: apiPrinters(await service.inventory('printers', identity)) }),
)

export const listMaterials = apiRoute('GET /api/v1/materials', 'read', async ({ service, identity }) =>
  Response.json({ data: apiMaterials(await service.inventory('consumables', identity)) }),
)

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
