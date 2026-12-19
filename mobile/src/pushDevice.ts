import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import appConfig from '../app.json'
import { parseNativeMessage, type NativePushAnswer } from '../../src/contracts/nativeBridge.ts'
import { messageFromApp, notificationUrl, pushAnswerScript, shouldAskPermission } from './notifications'

/** The channel the server's notices name; Android 13 shows the permission prompt only once the app has a channel to post in. */
const ANDROID_CHANNEL = 'default'

/** The Expo project the push token belongs to, which the owner's setup adds to `app.json`; without it the app has no token. */
const projectId = (appConfig.expo as { extra?: { eas?: { projectId?: unknown } } }).extra?.eas?.projectId

/**
 * This device's permission and, once granted, its push token. The system prompt appears only when `prompt` is true and the
 * system still allows one; after that, a refusal is theirs to change in the system settings. A token that can't be fetched
 * this time, such as while offline, is `failed`, so the page offers another try.
 */
export async function pushAnswer(prompt: boolean): Promise<NativePushAnswer> {
  if (typeof projectId !== 'string' || !projectId) return { status: 'unavailable' }
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
        name: 'Prints ready',
        importance: Notifications.AndroidImportance.DEFAULT,
      })
    }
    let permission = await Notifications.getPermissionsAsync()
    if (shouldAskPermission(prompt, permission)) permission = await Notifications.requestPermissionsAsync()
    if (permission.status === Notifications.PermissionStatus.DENIED) return { status: 'denied' }
    if (permission.status !== Notifications.PermissionStatus.GRANTED) return { status: 'undetermined' }
    const token = await Notifications.getExpoPushTokenAsync({ projectId })
    return { status: 'granted', token: token.data }
  } catch {
    return { status: 'failed' }
  }
}

/** A notice that arrives while the app is open still shows, without a sound or a badge. */
export function showNoticesInTheForeground() {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  })
}

export type OpenedNotice = { identifier: string; data: unknown }

function opened(response: Notifications.NotificationResponse | null): OpenedNotice | null {
  if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return null
  return { identifier: response.notification.request.identifier, data: response.notification.request.content.data }
}

/**
 * Calls `open` for the notice whose tap started the app, then for every tap while it runs. The system keeps the last tap
 * for as long as the process lives, so each one is cleared once handled; a shell that mounts again never reopens it.
 */
export function onNoticeOpened(open: (notice: OpenedNotice) => void) {
  const handle = (response: Notifications.NotificationResponse | null) => {
    const notice = opened(response)
    if (!notice) return
    open(notice)
    Notifications.clearLastNotificationResponse()
  }
  const subscription = Notifications.addNotificationResponseReceivedListener(handle)
  handle(Notifications.getLastNotificationResponse())
  return () => subscription.remove()
}

/**
 * Navigates to the page of each tapped notice, once per notice: `openOnce` outlives a remount of the listener, so the tap a
 * cold start reads back and the same tap the listener reports open the page once. Returns the unsubscribe.
 */
export function openTappedNotices(openOnce: (identifier: string) => boolean, navigate: (url: string) => void) {
  return onNoticeOpened(({ identifier, data }) => {
    const url = notificationUrl(data)
    if (url && openOnce(identifier)) navigate(url)
  })
}

/**
 * Answers a page's push-token question with this device's push answer, through `inject`. Only a page of this app may ask, and
 * any other message is ignored.
 */
export function answerPushMessage(url: string, data: string, inject: (script: string) => void) {
  if (!messageFromApp(url)) return
  const message = parseNativeMessage(data)
  if (message?.type === 'push-token') void pushAnswer(message.prompt).then((answer) => inject(pushAnswerScript(answer, message.id)))
}
