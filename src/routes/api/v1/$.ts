import { createFileRoute } from '@tanstack/react-router'
import { apiNotFound } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/$')({
  server: { handlers: { GET: apiNotFound, POST: apiNotFound, PUT: apiNotFound, PATCH: apiNotFound, DELETE: apiNotFound } },
})
