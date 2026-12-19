import { createFileRoute } from '@tanstack/react-router'
import { listPrinters } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/printers')({
  server: { handlers: { GET: listPrinters } },
})
