import { createFileRoute } from '@tanstack/react-router'
import { app } from '../../server/app'
import { withRequestContext } from '../../server/requestContext'

/** 204 once the link's contact is unsubscribed, else the same 404 for every link that does not work. */
export async function unsubscribeResponse(token: string) {
  const done = await (await app()).unsubscribeContact(token)
  return new Response(done ? null : 'not found', { status: done ? 204 : 404, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * Stops a contact's emails about one request. The unsubscribe page posts here, and so does a mail client's own unsubscribe
 * button (RFC 8058) from the `List-Unsubscribe` header, without a browser or a session: the signed token is the credential.
 * Only POST changes anything, so a link scanner that opens the email's links cannot unsubscribe anyone.
 */
export const Route = createFileRoute('/api/unsubscribe/$token')({
  server: {
    handlers: {
      POST: ({ request, params }) => withRequestContext(request, () => unsubscribeResponse(params.token), '/api/unsubscribe/…'),
    },
  },
})
