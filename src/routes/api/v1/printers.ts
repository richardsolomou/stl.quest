import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers, listPrinters } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/printers')({
  server: { handlers: apiHandlers({ GET: listPrinters }) },
})
