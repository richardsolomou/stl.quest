import { createFileRoute } from '@tanstack/react-router'
import { apiHandlers, createQuote } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/quotes')({
  server: { handlers: apiHandlers({ POST: createQuote }) },
})
