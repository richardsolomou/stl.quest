import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers, openApiDocument } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/openapi.json')({
  server: { handlers: apiHandlers({ GET: openApiDocument }) },
})
