import { createFileRoute } from '@tanstack/react-router'
import { actionHandlers, moveCopies } from '../../../server/apiV1'

// TanStack paths cannot hold the colon of `copies:move`, so the action is a parameter checked by name.
export const Route = createFileRoute('/api/v1/requests/$id/$action')({
  server: { handlers: actionHandlers({ 'copies:move': { POST: moveCopies } }) },
})
