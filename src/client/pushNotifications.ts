import type { NativePushAnswer } from '../contracts/nativeBridge'
import { notificationDestination } from '../core/notifications'
import { requestNativePush } from './nativeBridge'

type DeviceCall = (input: { data: { token: string } }) => Promise<unknown>

/**
 * Whether this account asked for notifications on this phone. Kept per account on the device, because the server forgets a
 * device when its session ends, and the next person to sign in here has not asked for anything.
 */
const optInKey = (userId: string) => `stlquest-push:${userId}`

export function pushOptedIn(userId: string) {
  try {
    return localStorage.getItem(optInKey(userId)) === 'on'
  } catch {
    return false
  }
}

function setOptedIn(userId: string, on: boolean) {
  try {
    if (on) localStorage.setItem(optInKey(userId), 'on')
    else localStorage.removeItem(optInKey(userId))
  } catch {
    // A web view without storage asks again next time.
  }
}

/**
 * Turns notifications on for this phone after the person asked for them: the only path that shows the system prompt. The
 * device is registered only once the system allows notifications; any other answer leaves everything as it was.
 */
export async function enablePush(userId: string, register: DeviceCall): Promise<NativePushAnswer | null> {
  const answer = await requestNativePush(true)
  if (answer?.status !== 'granted') return answer
  await register({ data: { token: answer.token } })
  setOptedIn(userId, true)
  return answer
}

/** Turns notifications off for this phone. The choice holds even when the server cannot be told this time. */
export async function disablePush(userId: string, unregister: DeviceCall) {
  setOptedIn(userId, false)
  const answer = await requestNativePush(false)
  if (answer?.status === 'granted') await unregister({ data: { token: answer.token } })
}

/**
 * Binds this phone to the signed-in session again when the account asked for notifications here: after a new sign-in, or
 * when the system hands out a new token. It never shows the system prompt.
 */
export async function refreshPush(userId: string, register: DeviceCall) {
  if (!pushOptedIn(userId)) return
  const answer = await requestNativePush(false)
  if (answer?.status === 'granted') await register({ data: { token: answer.token } })
}

/**
 * What opening this page from a notification asks for: nothing, the workspace already open, or a switch to another one. The
 * destination is checked the way the server writes it, so a link can only ever name a workspace, which the person must
 * still be a member of.
 */
export function notificationOpen(search: string, activeWorkspaceId: string | undefined) {
  const destination = notificationDestination(`/${search}`)
  if (!destination) return undefined
  return destination.workspaceId === activeWorkspaceId
    ? { kind: 'current' as const }
    : { kind: 'switch' as const, workspaceId: destination.workspaceId }
}
