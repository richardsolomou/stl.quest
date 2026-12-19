import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_EVENTS } from '../../src/contracts/nativeBridge.ts'
import { APP_URL } from './navigation'
import { tapOnce } from './notifications'

const DEFAULT_ACTION = 'expo.modules.notifications.actions.DEFAULT'

const expo = vi.hoisted(() => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
  setNotificationChannelAsync: vi.fn(),
  setNotificationHandler: vi.fn(),
  addNotificationResponseReceivedListener: vi.fn(),
  getLastNotificationResponse: vi.fn(),
  clearLastNotificationResponse: vi.fn(),
}))
const platform = vi.hoisted(() => ({ OS: 'ios' }))

vi.mock('expo-notifications', () => ({
  ...expo,
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
  AndroidImportance: { DEFAULT: 3 },
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
}))
vi.mock('react-native', () => ({ Platform: platform }))

/** The module under test, built with `projectId` in `app.json` (or none), since it reads the project once on load. */
async function pushDevice(projectId: string | null = 'project-1') {
  vi.resetModules()
  vi.doMock('../app.json', () => ({ default: { expo: projectId ? { extra: { eas: { projectId } } } : {} } }))
  return import('./pushDevice')
}

const permission = (status: string, canAskAgain = true) => ({ status, canAskAgain })

/** A tap on a notice, as expo-notifications reports it. */
const tap = (identifier: string, path: unknown, actionIdentifier = DEFAULT_ACTION) => ({
  actionIdentifier,
  notification: { request: { identifier, content: { data: { path } } } },
})

beforeEach(() => {
  platform.OS = 'ios'
  expo.getPermissionsAsync.mockResolvedValue(permission('granted'))
  expo.requestPermissionsAsync.mockResolvedValue(permission('granted'))
  expo.getExpoPushTokenAsync.mockResolvedValue({ data: 'ExponentPushToken[phone]' })
  expo.addNotificationResponseReceivedListener.mockReturnValue({ remove: vi.fn() })
  expo.getLastNotificationResponse.mockReturnValue(null)
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('pushAnswer', () => {
  it("hands over this phone's token once notifications are allowed, without a prompt", async () => {
    const { pushAnswer } = await pushDevice()
    expect(await pushAnswer(false)).toEqual({ status: 'granted', token: 'ExponentPushToken[phone]' })
    expect(expo.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'project-1' })
    expect(expo.requestPermissionsAsync).not.toHaveBeenCalled()
  })

  it('shows the system prompt only when the person asked', async () => {
    expo.getPermissionsAsync.mockResolvedValue(permission('undetermined'))
    const { pushAnswer } = await pushDevice()
    expect(await pushAnswer(false)).toEqual({ status: 'undetermined' })
    expect(expo.requestPermissionsAsync).not.toHaveBeenCalled()
    expect(await pushAnswer(true)).toEqual({ status: 'granted', token: 'ExponentPushToken[phone]' })
    expect(expo.requestPermissionsAsync).toHaveBeenCalledTimes(1)
  })

  it('answers denied, with no token, when the person refuses', async () => {
    expo.getPermissionsAsync.mockResolvedValue(permission('undetermined'))
    expo.requestPermissionsAsync.mockResolvedValue(permission('denied', false))
    const { pushAnswer } = await pushDevice()
    expect(await pushAnswer(true)).toEqual({ status: 'denied' })
    expect(expo.getExpoPushTokenAsync).not.toHaveBeenCalled()
  })

  it('answers failed when the token cannot be fetched this time, so the page offers another try', async () => {
    expo.getExpoPushTokenAsync.mockRejectedValue(new Error('offline'))
    const { pushAnswer } = await pushDevice()
    expect(await pushAnswer(true)).toEqual({ status: 'failed' })
  })

  it('answers unavailable from a build without an Expo project, asking nothing', async () => {
    const { pushAnswer } = await pushDevice(null)
    expect(await pushAnswer(true)).toEqual({ status: 'unavailable' })
    expect(expo.getPermissionsAsync).not.toHaveBeenCalled()
  })

  it("creates Android's default channel before asking, so Android 13 can show the prompt", async () => {
    platform.OS = 'android'
    const { pushAnswer } = await pushDevice()
    await pushAnswer(true)
    expect(expo.setNotificationChannelAsync).toHaveBeenCalledWith('default', expect.objectContaining({ importance: 3 }))
    expect(expo.setNotificationChannelAsync).toHaveBeenCalledBefore(expo.getPermissionsAsync)
  })

  it('creates no channel on iOS', async () => {
    const { pushAnswer } = await pushDevice()
    await pushAnswer(true)
    expect(expo.setNotificationChannelAsync).not.toHaveBeenCalled()
  })
})

describe('showNoticesInTheForeground', () => {
  it('shows a notice that arrives while the app is open, without a sound or a badge', async () => {
    const { showNoticesInTheForeground } = await pushDevice()
    showNoticesInTheForeground()
    const handler = expo.setNotificationHandler.mock.lastCall?.[0]
    expect(await handler?.handleNotification()).toEqual({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    })
  })
})

describe('openTappedNotices', () => {
  /** The tap listener the module subscribed. */
  const listener = () => (response: unknown) => expo.addNotificationResponseReceivedListener.mock.lastCall?.[0](response)

  it('opens the page of a tap that started the app, then clears that tap', async () => {
    expo.getLastNotificationResponse.mockReturnValue(tap('cold', '/?workspace=w1'))
    const { openTappedNotices } = await pushDevice()
    const navigate = vi.fn()
    openTappedNotices(tapOnce(), navigate)
    expect(navigate).toHaveBeenCalledWith(`${APP_URL}?workspace=w1`)
    expect(expo.clearLastNotificationResponse).toHaveBeenCalledTimes(1)
  })

  it('opens the page of each tap while the app runs, once per notice', async () => {
    const { openTappedNotices } = await pushDevice()
    const navigate = vi.fn()
    openTappedNotices(tapOnce(), navigate)
    listener()(tap('warm', '/?workspace=w2'))
    listener()(tap('warm', '/?workspace=w2'))
    expect(navigate.mock.calls).toEqual([[`${APP_URL}?workspace=w2`]])
    expect(expo.clearLastNotificationResponse).toHaveBeenCalledTimes(2)
  })

  it("opens a tap only once across a remount that reads the same tap back, while the shell's memory lasts", async () => {
    expo.getLastNotificationResponse.mockReturnValue(tap('cold', '/'))
    const { openTappedNotices } = await pushDevice()
    const navigate = vi.fn()
    const openOnce = tapOnce()
    openTappedNotices(openOnce, navigate)()
    openTappedNotices(openOnce, navigate)
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('ignores a dismissed notice, an action other than the tap, and a payload naming anywhere else', async () => {
    const { openTappedNotices } = await pushDevice()
    const navigate = vi.fn()
    openTappedNotices(tapOnce(), navigate)
    listener()(tap('action', '/', 'snooze'))
    listener()(tap('elsewhere', 'https://example.com/'))
    listener()(null)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('stops listening when unsubscribed', async () => {
    const remove = vi.fn()
    expo.addNotificationResponseReceivedListener.mockReturnValue({ remove })
    const { openTappedNotices } = await pushDevice()
    openTappedNotices(tapOnce(), vi.fn())()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe('answerPushMessage', () => {
  const ask = (prompt: boolean) => JSON.stringify({ type: 'push-token', prompt })

  it("answers a page of the app with this phone's push answer, as the event the page waits for", async () => {
    const { answerPushMessage } = await pushDevice()
    const inject = vi.fn()
    answerPushMessage(`${APP_URL}settings/account`, ask(false), inject)
    await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(1))
    expect(inject).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify(NATIVE_EVENTS.push)))
    expect(inject).toHaveBeenCalledWith(expect.stringContaining('ExponentPushToken[phone]'))
    expect(expo.requestPermissionsAsync).not.toHaveBeenCalled()
  })

  it('names the question it answers, so the page can tell a late answer from the one it waits for', async () => {
    const { answerPushMessage } = await pushDevice()
    const inject = vi.fn()
    const id = 'q'.repeat(32)
    answerPushMessage(APP_URL, JSON.stringify({ type: 'push-token', prompt: false, id }), inject)
    await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(1))
    expect(inject).toHaveBeenCalledWith(
      expect.stringContaining(JSON.stringify({ status: 'granted', token: 'ExponentPushToken[phone]', id })),
    )
  })

  it('answers a page built before question ids without one', async () => {
    const { answerPushMessage } = await pushDevice()
    const inject = vi.fn()
    answerPushMessage(APP_URL, ask(false), inject)
    await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(1))
    expect(inject).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify({ status: 'granted', token: 'ExponentPushToken[phone]' })))
  })

  it("passes the page's prompt flag through", async () => {
    expo.getPermissionsAsync.mockResolvedValue(permission('undetermined'))
    const { answerPushMessage } = await pushDevice()
    const inject = vi.fn()
    answerPushMessage(APP_URL, ask(true), inject)
    await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(1))
    expect(expo.requestPermissionsAsync).toHaveBeenCalledTimes(1)
  })

  it('ignores a page from anywhere else, and a message that is not a push question', async () => {
    const { answerPushMessage } = await pushDevice()
    const inject = vi.fn()
    answerPushMessage('https://example.com/', ask(true), inject)
    answerPushMessage(APP_URL, JSON.stringify({ type: 'something-else' }), inject)
    answerPushMessage(APP_URL, 'not json', inject)
    await Promise.resolve()
    expect(expo.getPermissionsAsync).not.toHaveBeenCalled()
    expect(inject).not.toHaveBeenCalled()
  })
})
