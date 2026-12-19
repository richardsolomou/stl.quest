import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers, createRequest, listRequests } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/requests')({
  server: { handlers: apiHandlers({ GET: listRequests, POST: createRequest }) },
})
