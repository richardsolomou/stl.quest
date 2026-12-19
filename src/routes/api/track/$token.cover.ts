import { createFileRoute } from '@tanstack/react-router'
import { imageContentType } from '../../../core/coverImage'
import { thumbnailMime } from '../../../core/assetKeys'
import { isTrackingToken } from '../../../core/tracking'
import { app } from '../../../server/app'
import { logger } from '../../../server/logger'
import { withRequestContext } from '../../../server/requestContext'
import { readThumbnail } from '../../../server/thumbnail'

const notFound = () => new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

// Revalidated rather than cached for long, so a rotated link stops showing the picture as well as the page.
const imageResponse = (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>, contentType: string) =>
  new Response(bytes, {
    headers: { 'Content-Type': contentType, 'Content-Length': String(bytes.byteLength), 'Cache-Control': 'private, no-cache' },
  })

/** The picture a tracking page shows: the model's thumbnail, else the cover someone gave or its source's cached image. */
export const Route = createFileRoute('/api/track/$token/cover')({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        withRequestContext(
          request,
          async () => {
            const context = isTrackingToken(params.token) ? await (await app()).trackingWorkspace(params.token) : undefined
            const printRequest = context && (await context.service.getRequest(context.requestId))
            if (!printRequest) return notFound()
            if (printRequest.thumbnailPath) {
              const thumbnail = await readThumbnail(context.assets, printRequest.thumbnailPath)
              if (thumbnail.status === 'ready') return imageResponse(thumbnail.bytes, thumbnailMime(printRequest.thumbnailPath))
              if (thumbnail.status === 'unavailable') {
                logger.warn(
                  { err: thumbnail.error, event: 'thumbnail_read_failed', request_id: printRequest.id },
                  'thumbnail storage read failed',
                )
              }
            }
            // Only an image already stored: a signed-out page never makes the server fetch from the source site.
            const cached = await context.service.cachedSourceImage(printRequest)
            return cached ? imageResponse(cached, imageContentType(cached) ?? 'application/octet-stream') : notFound()
          },
          '/api/track/…/cover',
        ),
    },
  },
})
