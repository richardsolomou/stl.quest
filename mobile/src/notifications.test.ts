import { describe, expect, it } from 'vitest'
import { messageFromApp, notificationUrl, pushAnswerScript, shouldAskPermission, tapOnce } from './notifications'

const APP = 'https://stl.quest/'

describe('notificationUrl', () => {
  it('opens the page the server named inside the app', () => {
    expect(notificationUrl({ path: '/?workspace=ws-1' }, APP)).toBe('https://stl.quest/?workspace=ws-1')
  })

  it('keeps the app’s base path', () => {
    expect(notificationUrl({ path: '/?workspace=ws-1' }, 'https://example.com/prints/')).toBe('https://example.com/prints/?workspace=ws-1')
  })

  it.each([
    ['no data', undefined],
    ['data without a path', { workspace: 'ws-1' }],
    ['a path that is not text', { path: 42 }],
    ['a full address', { path: 'https://example.com/?workspace=ws-1' }],
    ['a protocol-relative address', { path: '//example.com/?workspace=ws-1' }],
    ['a path past any the server writes', { path: `/?workspace=${'a'.repeat(2_048)}` }],
  ])('opens nothing for %s', (_, data) => {
    expect(notificationUrl(data, APP)).toBeNull()
  })
})

describe('messageFromApp', () => {
  it('trusts a page of the app and nothing else', () => {
    expect([messageFromApp('https://stl.quest/settings', APP), messageFromApp('https://example.com/', APP)]).toEqual([true, false])
  })
})

describe('pushAnswerScript', () => {
  it('hands the page the answer as the event it waits for, with every value encoded as JSON', () => {
    expect(pushAnswerScript({ status: 'granted', token: 'ExponentPushToken["x"]' })).toBe(
      'window.dispatchEvent(new CustomEvent("stlquest-native-push", { detail: {"status":"granted","token":"ExponentPushToken[\\"x\\"]"} })); true;',
    )
  })
})

describe('tapOnce', () => {
  it('opens a notification once when a cold start and the listener both report its tap', () => {
    const open = tapOnce()
    expect([open('n-1'), open('n-1'), open('n-2')]).toEqual([true, false, true])
  })
})

describe('shouldAskPermission', () => {
  it.each([
    ['a first ask', true, { status: 'undetermined', canAskAgain: true }, true],
    ['an Android refusal the system still lets the app ask about again', true, { status: 'denied', canAskAgain: true }, true],
    ['a refusal only the phone’s settings can change', true, { status: 'denied', canAskAgain: false }, false],
    ['notifications already allowed', true, { status: 'granted', canAskAgain: true }, false],
    ['a silent check', false, { status: 'undetermined', canAskAgain: true }, false],
  ] as const)('%s: %s', (_case, prompt, permission, expected) => {
    expect(shouldAskPermission(prompt, permission)).toBe(expected)
  })
})
