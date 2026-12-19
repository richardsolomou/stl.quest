import { describe, expect, it } from 'vitest'
import { nativePlatformFromUserAgent, nativeUserAgent, parseNativeUserAgent } from './nativeBridge'

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

describe('the native user agent token', () => {
  it.each([
    { version: '1.0.0', platform: 'ios', capabilities: [] },
    { version: '2.4.1', platform: 'android', capabilities: ['share', 'auth-session'] },
  ] as const)('reads back what the shell wrote for $platform', (shell) => {
    expect(parseNativeUserAgent(`${SAFARI} ${nativeUserAgent(shell)}`)).toEqual(shell)
  })

  it('writes a user agent product with its platform and capabilities as the comment', () => {
    expect(nativeUserAgent({ version: '1.0.0', platform: 'android', capabilities: ['share', 'push'] })).toBe(
      'STLQuestNative/1.0.0 (android; share,push)',
    )
  })

  it.each([
    ['an ordinary browser', SAFARI],
    ['no user agent', undefined],
    ['an unknown platform', `${SAFARI} STLQuestNative/1.0.0 (windows; )`],
    ['a malformed version', `${SAFARI} STLQuestNative/latest (ios; )`],
    ['a capability that is not a name', `${SAFARI} STLQuestNative/1.0.0 (ios; share,,push)`],
    ['a product that only starts with the name', `${SAFARI} STLQuestNativeX/1.0.0 (ios; )`],
  ])('finds no shell in %s', (_, userAgent) => {
    expect(parseNativeUserAgent(userAgent)).toBeNull()
  })

  it('refuses to write a capability the page could not read back', () => {
    expect(() => nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['Share Sheet'] })).toThrow('Invalid native capability')
  })

  it.each(['share-bot', 'webcrawl', 'spider-sync', 'headless-print'])(
    'refuses a capability that analytics would read as a bot: %s',
    (capability) => {
      expect(() => nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: [capability] })).toThrow('Invalid native capability')
    },
  )
})

describe('the platform for store policy', () => {
  it.each([
    ['a well-formed token', `${SAFARI} STLQuestNative/1.0.0 (ios; share)`, 'ios'],
    ['a token without capabilities', `${SAFARI} STLQuestNative/1.0.0 (android; )`, 'android'],
    ['a version this page cannot read', `${SAFARI} STLQuestNative/3.0.0-beta.1 (ios; share)`, 'ios'],
    ['capabilities this page cannot read', `${SAFARI} STLQuestNative/3.0.0 (android; Share Sheet; push)`, 'android'],
  ] as const)('reads the platform from %s', (_, userAgent, platform) => {
    expect(nativePlatformFromUserAgent(userAgent)).toBe(platform)
  })

  it.each([
    ['an ordinary browser', SAFARI],
    ['no user agent', undefined],
    ['an unknown platform', `${SAFARI} STLQuestNative/1.0.0 (windows; )`],
    ['a platform that only starts with a known one', `${SAFARI} STLQuestNative/1.0.0 (iosx; )`],
    ['a product that only starts with the name', `${SAFARI} STLQuestNativeX/1.0.0 (ios; )`],
  ])('finds no platform in %s', (_, userAgent) => {
    expect(nativePlatformFromUserAgent(userAgent)).toBeNull()
  })
})
