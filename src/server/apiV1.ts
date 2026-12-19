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

/** Any other v1 path answers in the API's error shape rather than with the app's page. */
export const apiNotFound = ({ request }: { request: Request }) =>
  withRequestContext(request, async () => apiError('not_found', serverMessages().server.api.notFound))
