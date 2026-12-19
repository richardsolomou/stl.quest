import { createFileRoute } from '@tanstack/react-router'
import { isTrackingToken } from '../../../core/tracking'
import { app } from '../../../server/app'
import { withRequestContext } from '../../../server/requestContext'

/**
 * The workspace logo a tracking page shows. Served apart from the page's data, which refetches every few seconds, so the
 * browser caches the image instead of downloading it with every refresh.
 */
export const Route = createFileRoute('/api/track/$token/logo')({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        withRequestContext(
          request,
          async () => {
            const context = isTrackingToken(params.token) ? await (await app()).trackingWorkspace(params.token) : undefined
            const logo = context && (await context.service.trackingLogo())
            if (!logo) return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
            const bytes = Buffer.from(logo.data, 'base64')
            return new Response(bytes, {
              headers: {
                'Content-Type': logo.contentType,
                'Content-Length': String(bytes.byteLength),
                'Cache-Control': 'private, max-age=3600',
              },
            })
          },
          '/api/track/…/logo',
        ),
    },
  },
})
