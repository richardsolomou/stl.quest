import { createFileRoute } from '@tanstack/react-router'
import { withRequestContext } from '../../server/requestContext'
import { receiveStoreWebhook } from '../../server/storeIngest'

export const Route = createFileRoute('/api/stores/$provider/$connectionId')({
  server: {
    handlers: {
      POST: ({ request, params }) => withRequestContext(request, () => receiveStoreWebhook(request, params.provider, params.connectionId)),
    },
  },
})
