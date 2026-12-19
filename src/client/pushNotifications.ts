import type { NativePushAnswer } from '../contracts/nativeBridge'
import { notificationDestination } from '../core/notifications'
import { requestNativePush } from './nativeBridge'

type DeviceCall = (input: { data: { token: string } }) => Promise<unknown>

/**
 * The push token this account registered on this phone, kept per account on the device: its presence is the opt-in. The
 * server forgets a device when its session ends, and the next person to sign in here has not asked for anything. Keeping the
 * token lets turning off unregister it without asking the shell, which may no longer hand one out.
 */
const optInKey = (userId: string) => `stlquest-push:${userId}`

function registeredToken(userId: string) {
  try {
    return localStorage.getItem(optInKey(userId))
  } catch {
    return null
  }
}

export function pushOptedIn(userId: string) {
  return registeredToken(userId) !== null
}

/** Fired on `window` whenever this page changes an account's opt-in, so a switch already showing can follow it. */
export const PUSH_OPT_IN_CHANGED = 'stlquest-push-opt-in-changed'

function remember(userId: string, token: string | null) {
  try {
    if (token) localStorage.setItem(optInKey(userId), token)
    else localStorage.removeItem(optInKey(userId))
  } catch {
    // A web view without storage asks again next time.
  }
  window.dispatchEvent(new Event(PUSH_OPT_IN_CHANGED))
}

let pending: Promise<unknown> = Promise.resolve()

/**
 * Runs push changes one at a time, so turning off while a visit's refresh still waits on the shell cannot be undone by
 * that refresh registering afterwards.
 */
function oneAtATime<Result>(change: () => Promise<Result>): Promise<Result> {
  const run = pending.then(change, change)
  pending = run.catch(() => undefined)
  return run
}

/**
 * Turns notifications on for this phone after the person asked for them: the only path that shows the system prompt. The
 * device is registered only once the system allows notifications; any other answer leaves everything as it was. No answer
 * in time counts as `failed`, a passing failure the person can try again.
 */
export function enablePush(userId: string, register: DeviceCall): Promise<NativePushAnswer> {
  return oneAtATime(async () => {
    const answer = (await requestNativePush(true)) ?? { status: 'failed' }
    if (answer.status !== 'granted') return answer
    await register({ data: { token: answer.token } })
    remember(userId, answer.token)
    return answer
  })
}

/** Turns notifications off for this phone by unregistering the token it registered. Stays on when the server can't be told. */
export function disablePush(userId: string, unregister: DeviceCall) {
  return oneAtATime(async () => {
    const token = registeredToken(userId)
    if (token) await unregister({ data: { token } })
    remember(userId, null)
  })
}

/**
 * Binds this phone to the signed-in session again when the account asked for notifications here: after a new sign-in, or
 * when the system hands out a new token. Turns it off when notifications were turned off in the phone's settings. It never
 * shows the system prompt.
 */
export function refreshPush(userId: string, register: DeviceCall, unregister: DeviceCall) {
  return oneAtATime(async () => {
    const token = registeredToken(userId)
    if (!token) return
    const answer = await requestNativePush(false)
    if (answer?.status === 'granted') {
      await register({ data: { token: answer.token } })
      remember(userId, answer.token)
    } else if (answer?.status === 'denied') {
      await unregister({ data: { token } })
      remember(userId, null)
    }
  })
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
