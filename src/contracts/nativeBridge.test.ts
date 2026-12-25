import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import {
  NATIVE_CAPABILITIES,
  NATIVE_PLATFORMS,
  nativePlatformFromUserAgent,
  nativeUserAgent,
  parseNativeDownload,
  parseNativeMessage,
  parseNativePushAnswer,
  parseNativeUserAgent,
} from './nativeBridge'

// The bot filter of the installed posthog-js, which lives in its own dependency.
const require = createRequire(import.meta.url)
const { isBlockedUA } = createRequire(require.resolve('posthog-js'))('@posthog/core') as { isBlockedUA: (userAgent: string) => boolean }

const QUESTION = 'a'.repeat(32)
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

describe('the token analytics sees', () => {
  it('ships push, so the bot check below covers a real capability', () => {
    expect(NATIVE_CAPABILITIES).toContain('push')
  })

  it.each(NATIVE_PLATFORMS)('passes posthog-js bot filtering with every shipped capability on %s', (platform) => {
    expect(isBlockedUA(nativeUserAgent({ version: '1.0.0', platform, capabilities: NATIVE_CAPABILITIES }))).toBe(false)
  })

  it('would catch a capability name that posthog-js treats as a bot', () => {
    expect(isBlockedUA(nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['prerender'] }))).toBe(true)
  })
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

describe('the messages between the page and the shell', () => {
  it.each([true, false])('reads the page asking for a push token with prompt %s', (prompt) => {
    expect(parseNativeMessage(JSON.stringify({ type: 'push-token', prompt }))).toEqual({ type: 'push-token', prompt })
  })

  it.each([
    ['text that is not JSON', 'push-token'],
    ['an unknown type', JSON.stringify({ type: 'share', prompt: true })],
    ['a prompt that is not a yes or no', JSON.stringify({ type: 'push-token', prompt: 'yes' })],
    ['a message past the length any page sends', JSON.stringify({ type: 'push-token', prompt: true, padding: 'x'.repeat(1_024) })],
    ['something that is not text', { type: 'push-token', prompt: true }],
    ['JSON null', 'null'],
  ])('ignores %s', (_, raw) => {
    expect(parseNativeMessage(raw)).toBeNull()
  })

  it.each([
    [
      { status: 'granted', token: 'ExponentPushToken[abc]' },
      { status: 'granted', token: 'ExponentPushToken[abc]' },
    ],
    [{ status: 'denied', token: 'ExponentPushToken[abc]' }, { status: 'denied' }],
    [{ status: 'undetermined' }, { status: 'undetermined' }],
    [{ status: 'unavailable' }, { status: 'unavailable' }],
    [{ status: 'failed' }, { status: 'failed' }],
    [{ status: 'granted', token: `ExponentPushToken[${'a'.repeat(300)}]` }, null],
    [{ status: 'granted' }, null],
    [{ status: 'granted', token: '' }, null],
    [{ status: 'maybe' }, null],
    ['granted', null],
  ])('reads the shell answering %j as %j', (detail, expected) => {
    expect(parseNativePushAnswer(typeof detail === 'object' ? { ...detail, id: QUESTION } : detail, QUESTION)).toEqual(expected)
  })

  it('reads the page asking with the id of its question', () => {
    expect(parseNativeMessage(JSON.stringify({ type: 'push-token', prompt: true, id: QUESTION }))).toEqual({
      type: 'push-token',
      prompt: true,
      id: QUESTION,
    })
  })

  it.each([
    ['too short', 'abc'],
    ['not text', 42],
    ['with characters no page sends', `${QUESTION}"`],
  ])('ignores a push question whose id is %s', (_, id) => {
    expect(parseNativeMessage(JSON.stringify({ type: 'push-token', prompt: true, id }))).toBeNull()
  })

  it.each([
    ['another question', { status: 'failed', id: 'b'.repeat(32) }],
    ['no question, once the shell names its questions', { status: 'granted', token: 'ExponentPushToken[abc]' }],
  ])('ignores an answer to %s', (_, detail) => {
    expect(parseNativePushAnswer(detail, QUESTION)).toBeNull()
  })

  it('reads any answer from a shell that names no questions', () => {
    expect(parseNativePushAnswer({ status: 'denied' }, undefined)).toEqual({ status: 'denied' })
  })
})

describe('asking the shell for a download', () => {
  it('reads an address as long as the largest batch names', () => {
    const url = `https://stl.quest/api/files/batch?${Array.from({ length: 250 }, () => `id=${crypto.randomUUID()}`).join('&')}`
    expect(parseNativeDownload(JSON.stringify({ type: 'download', url }))).toEqual({ type: 'download', url })
  })

  it.each(['', '[]', 'null', '{"type":"download"}', '{"type":"download","url":1}', '{"type":"push-token","prompt":true}'])(
    'reads none from %j',
    (raw) => {
      expect(parseNativeDownload(raw)).toBeNull()
    },
  )
})
