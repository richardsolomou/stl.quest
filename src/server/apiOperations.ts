import type { z } from 'zod'
import { apiMaterials, apiPrinters, apiRequest, apiRequestPage } from '../core/api'
import type { ApiContext } from './api'
import type { apiCopyMoveInputSchema, apiLinkRequestInputSchema, apiRequesterInputSchema, apiRequestListQuerySchema } from './apiSchemas'
import { resolveSourceImage } from './sourcePreview'

// What the public API can do, once a call is authenticated and its input checked. The REST endpoints and the MCP tools
// both call these, so the two answer the same way and cannot drift apart. Each goes through `STLQuestService`, which
// authorizes the call, scopes it to the token's workspace, and publishes its event.

export async function listPrinters({ service, identity }: ApiContext) {
  return { data: apiPrinters(await service.inventory('printers', identity)) }
}

export async function listMaterials({ service, identity }: ApiContext) {
  return { data: apiMaterials(await service.inventory('consumables', identity)) }
}

export async function listRequests({ service, identity }: ApiContext, query: z.output<typeof apiRequestListQuerySchema>) {
  const { requests } = await service.listRequests(identity, false, { archived: query.archived })
  return apiRequestPage(requests, query)
}

export async function getRequest({ service, identity }: ApiContext, id: string) {
  return apiRequest(await service.listedRequest(id, identity))
}

/** Saves a request from a link, with the link's cover picture as the site gives it, and answers with the new request. */
export async function createLinkedRequest(context: ApiContext, input: z.output<typeof apiLinkRequestInputSchema>) {
  const { printType, requester, ...fields } = input
  const id = await context.service.createLinkedRequest(
    {
      ...fields,
      requestedPrintType: printType,
      requester: serviceRequester(requester),
      sourceImageUrl: await resolveSourceImage(fields.sourceUrl),
    },
    context.identity,
  )
  return await getRequest(context, id)
}

/** The requester as the service names it: a member by their user ID, or a contact as given. */
export function serviceRequester(requester: z.output<typeof apiRequesterInputSchema>) {
  return requester.kind === 'member' ? { kind: 'member' as const, userId: requester.id } : requester
}

export async function moveCopies(context: ApiContext, id: string, move: z.output<typeof apiCopyMoveInputSchema>) {
  await context.service.moveCopies({ id, ...move }, context.identity)
  return await getRequest(context, id)
}

export async function quoteRequest({ service, identity }: ApiContext, requestId: string) {
  return await service.quote({ requestId }, identity)
}
