import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers, getRequest } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/requests/$id')({
  server: { handlers: apiHandlers({ GET: getRequest }) },
})
