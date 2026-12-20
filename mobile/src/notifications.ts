import { NATIVE_EVENTS, type NativePushAnswer } from '../../src/contracts/nativeBridge.ts'
import { APP_URL, classifyNavigation } from './navigation'

const MAX_PATH_LENGTH = 2_048

/**
 * Where tapping a notification goes, from the app-relative path the server put in its data, under the app's base path.
 *
 * Only a page of this app: a payload naming anywhere else, or nothing usable, opens nothing. The page checks the
 * destination again when it opens, and the server checks that the person may still see it.
 */
export function notificationUrl(data: unknown, appUrl = APP_URL): string | null {
  if (!data || typeof data !== 'object') return null
  const path = (data as Record<string, unknown>).path
  if (typeof path !== 'string' || path.length > MAX_PATH_LENGTH || !path.startsWith('/') || path.startsWith('//')) return null
  const decision = classifyNavigation(appUrl + path.slice(1), appUrl)
  return decision.kind === 'internal' ? decision.url : null
}

/** Whether a message came from a page of this app, so a page that got into the web view some other way cannot ask for a token. */
export function messageFromApp(url: string, appUrl = APP_URL) {
  return classifyNavigation(url, appUrl).kind === 'internal'
}

/**
 * The script that hands the page the shell's push answer, as the event the page waits for, naming the question `id` it
 * answers; a page built before ids asks with none and gets none back.
 */
export function pushAnswerScript(answer: NativePushAnswer, id?: string) {
  const detail = id === undefined ? answer : { ...answer, id }
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(NATIVE_EVENTS.push)}, { detail: ${JSON.stringify(detail)} })); true;`
}

/**
 * Whether asking for permission should show the system prompt: only when the person asked, and only while the system still
 * allows a prompt. Android 13 and later allow a second prompt after one refusal; after that, only the phone's settings can.
 */
export function shouldAskPermission(prompt: boolean, permission: { status: string; canAskAgain: boolean }) {
  return prompt && permission.status !== 'granted' && permission.canAskAgain
}

/**
 * Remembers which notifications were opened, so the tap a cold start reads back and the same tap the listener reports open
 * the page once.
 */
export function tapOnce() {
  const opened = new Set<string>()
  return (identifier: string) => {
    if (opened.has(identifier)) return false
    opened.add(identifier)
    return true
  }
}
