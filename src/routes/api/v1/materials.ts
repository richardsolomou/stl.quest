import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers, listMaterials } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/materials')({
  server: { handlers: apiHandlers({ GET: listMaterials }) },
})
