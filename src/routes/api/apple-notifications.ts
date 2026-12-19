import { createFileRoute } from '@tanstack/react-router'
import { app } from '../../server/app'
import { appleNotificationResponse } from '../../server/appleAuth'
import { withRequestContext } from '../../server/requestContext'

// Apple's server-to-server notifications for Sign in with Apple. Apple signs each one, so the route needs no session.
export const Route = createFileRoute('/api/apple-notifications')({
  server: {
    handlers: {
      POST: ({ request }) =>
        withRequestContext(request, async () => {
          const instance = await app()
          return appleNotificationResponse(request, instance.appleAccountChanged, instance.appleNotificationAudiences)
        }),
    },
  },
})
