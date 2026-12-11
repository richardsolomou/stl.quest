import { createFileRoute } from '@tanstack/react-router'
import { receivePrintSkipsRequest } from '../../../server/bambuddyIngest'
import { withRequestContext } from '../../../server/requestContext'

export const Route = createFileRoute('/api/bambuddy/skipped')({
  server: {
    handlers: {
      POST: ({ request }) => withRequestContext(request, () => receivePrintSkipsRequest(request)),
    },
  },
})
