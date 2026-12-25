import { describe, expect, it } from 'vitest'
import { parseNativeUserAgent } from '../../src/contracts/nativeBridge.ts'
import { shellUserAgent } from './shell'

const WEBVIEW =
  'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36'
const capabilities = (verifiedAuth: boolean) =>
  parseNativeUserAgent(`${WEBVIEW} ${shellUserAgent('ios', '1.0.0', verifiedAuth)}`)?.capabilities

describe('shellUserAgent', () => {
  it.each([
    ['ios', ['download']],
    // Android's web view downloads through the system itself, so its page keeps opening the file.
    ['android', []],
  ])('tells the page it runs in the %s app and what the app can do', (platform, own) => {
    expect(parseNativeUserAgent(`${WEBVIEW} ${shellUserAgent(platform, '1.0.0', true)}`)).toEqual({
      version: '1.0.0',
      platform,
      capabilities: ['verified-auth-session', 'push', 'push-question-ids', ...own],
    })
  })

  it('offers push, and push answers that name their question, on every device', () => {
    expect(capabilities(false)).toEqual(expect.arrayContaining(['push', 'push-question-ids']))
  })

  it('offers provider sign-in only on a device that can prove it', () => {
    expect(capabilities(true)).toContain('verified-auth-session')
    expect(capabilities(false)).not.toContain('verified-auth-session')
  })

  it('refuses a platform the app does not ship on', () => {
    expect(() => shellUserAgent('web', '1.0.0', true)).toThrow('does not run on web')
  })
})
