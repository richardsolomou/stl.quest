import { describe, expect, it } from 'vitest'
import { parseNativeUserAgent } from '../../src/contracts/nativeBridge.ts'
import { SHELL_CAPABILITIES, shellUserAgent } from './shell'

const WEBVIEW =
  'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36'

describe('shellUserAgent', () => {
  it.each(['ios', 'android'])('tells the page it runs in the %s app and what the app can do', (platform) => {
    expect(parseNativeUserAgent(`${WEBVIEW} ${shellUserAgent(platform, '1.0.0')}`)).toEqual({
      version: '1.0.0',
      platform,
      capabilities: SHELL_CAPABILITIES,
    })
  })

  it('offers push, which the shell answers and opens tapped notices for', () => {
    expect(SHELL_CAPABILITIES).toContain('push')
  })

  it('tells the page its push answers name their question, which older shells leave out', () => {
    expect(SHELL_CAPABILITIES).toContain('push-question-ids')
  })

  it('offers no provider sign-in until the shell runs the app-bound start', () => {
    expect(SHELL_CAPABILITIES).not.toContain('verified-auth-session')
  })

  it('refuses a platform the app does not ship on', () => {
    expect(() => shellUserAgent('web', '1.0.0')).toThrow('does not run on web')
  })
})
