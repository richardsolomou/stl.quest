import { app } from './app'
import { normalizeAuthHeaders } from './authCookies'
import { serverMessages } from './locale'
import { mutationRpc } from './rpc'

/**
 * Binds the phone's push token to the account and session signed in on it. The app's page calls it with `fetch`, so
 * it keeps the ordinary mutation origin check. Takes the request rather than reaching for it, so a test can send it.
 */
export function registerPushDeviceRequest(request: Request, token: string) {
  return mutationRpc(async () => {
    const { instance, userId, sessionId } = await deviceSession(request)
    await instance.repository.registerPushDevice({ token, userId, sessionId }, Date.now())
    return null
  }, request)
}

export function unregisterPushDeviceRequest(request: Request, token: string) {
  return mutationRpc(async () => {
    const { instance, userId } = await deviceSession(request)
    await instance.repository.unregisterPushDevice(userId, token)
    return null
  }, request)
}

async function deviceSession(request: Request) {
  const instance = await app()
  const found = await instance.auth.api.getSession({ headers: normalizeAuthHeaders(request.headers) })
  if (!found) throw new Response(serverMessages().server.access.unauthenticated, { status: 401 })
  // An administrator's phone must not start or stop getting the impersonated user's notifications.
  if (found.session.impersonatedBy) throw new Response(serverMessages().server.access.forbidden, { status: 403 })
  return { instance, userId: found.user.id, sessionId: found.session.id }
}
