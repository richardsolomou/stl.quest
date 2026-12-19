import { createFileRoute } from '@tanstack/react-router'
import { appPath } from '../../basePath'
import { unsubscribePath } from '../../core/tracking'
import { app } from '../../server/app'
import { withRequestContext } from '../../server/requestContext'

/** 204 once the link's contact is unsubscribed, else the same 404 for every link that does not work. */
export async function unsubscribeResponse(token: string) {
  const done = await (await app()).unsubscribeContact(token)
  return new Response(done ? null : 'not found', { status: done ? 204 : 404, headers: { 'Cache-Control': 'no-store' } })
}

/** Sends a mail client that opens the one-click link in a browser, rather than posting to it, to the unsubscribe page. */
export async function unsubscribePageRedirect(token: string) {
  return new Response(null, { status: 303, headers: { Location: appPath(unsubscribePath(token)), 'Cache-Control': 'no-store' } })
}

/**
 * Stops a contact's emails about one request. The unsubscribe page posts here, and so does a mail client's own unsubscribe
 * button (RFC 8058) from the `List-Unsubscribe` header, without a browser or a session: the signed token is the credential.
 * Only POST changes anything, so a link scanner that opens the email's links cannot unsubscribe anyone.
 */
export const Route = createFileRoute('/api/unsubscribe/$token')({
  server: {
    handlers: {
      GET: ({ request, params }) => withRequestContext(request, () => unsubscribePageRedirect(params.token), '/api/unsubscribe/…'),
      POST: ({ request, params }) => withRequestContext(request, () => unsubscribeResponse(params.token), '/api/unsubscribe/…'),
    },
  },
})
