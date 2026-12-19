import { describe, expect, it } from 'vitest'
import {
  APP_URL,
  applicationNavigationScript,
  classifyNavigation,
  externalOpenStrategies,
  isServerFailure,
  leftTheApp,
  nativeDownloadUrl,
  requestDecision,
  resolveApplicationUrl,
  SLICER_PROTOCOLS,
} from './navigation'

describe('resolveApplicationUrl', () => {
  it('shows the hosted service by default', () => {
    expect([resolveApplicationUrl(undefined), APP_URL]).toEqual(['https://stl.quest/', 'https://stl.quest/'])
  })

  it('keeps a development server with its base path', () => {
    expect(resolveApplicationUrl('http://10.0.2.2:3000/stl')).toBe('http://10.0.2.2:3000/stl/')
  })

  it.each(['ftp://stl.quest/', 'https://user:secret@stl.quest/', 'https://stl.quest/?next=/', 'stl.quest'])('refuses %s', (configured) => {
    expect(() => resolveApplicationUrl(configured)).toThrow('EXPO_PUBLIC_APP_URL')
  })
})

describe('classifyNavigation', () => {
  it.each(['https://stl.quest/', 'https://stl.quest/w/farm/board?view=queue#card'])('keeps %s in the app', (url) => {
    expect(classifyNavigation(url)).toEqual({ kind: 'internal', url })
  })

  it('keeps only the base path of a server that has one in the app', () => {
    const appUrl = 'https://prints.example/stl/'
    expect(
      ['https://prints.example/stl', 'https://prints.example/stl/w/farm', 'https://prints.example/stlx', 'https://prints.example/'].map(
        (url) => classifyNavigation(url, appUrl).kind,
      ),
    ).toEqual(['internal', 'internal', 'external', 'external'])
  })

  it.each([
    'https://www.printables.com/model/1',
    'http://stl.quest/',
    'https://stl.quest.evil.example/',
    'mailto:help@stl.quest',
    'tel:+441234',
    'orcaslicer://open?file=https%3A%2F%2Fstl.quest%2Fapi%2Fslicer%2Fa%2Fb',
  ])('hands %s to another app', (url) => {
    expect(classifyNavigation(url).kind).toBe('external')
  })

  it.each([
    'https://user:secret@stl.quest/',
    'javascript:alert(1)',
    'file:///etc/hosts',
    'intent://scan#Intent;end',
    'not a url',
    'about:blank',
    'bambustudio://open?file=https%3A%2F%2Fstl.quest%2F',
  ])('blocks %s', (url) => {
    expect(classifyNavigation(url)).toEqual({ kind: 'blocked' })
  })
})

describe('requestDecision', () => {
  it('lets a frame inside the page load what the page asked for', () => {
    expect(requestDecision({ url: 'https://www.youtube.com/embed/x', isTopFrame: false })).toEqual({ kind: 'frame' })
  })

  it('classifies a top-level request', () => {
    expect(requestDecision({ url: 'https://evil.example/', isTopFrame: true })).toEqual({ kind: 'external', url: 'https://evil.example/' })
  })

  it("treats Android's request without the flag as top level", () => {
    expect([requestDecision({ url: 'https://evil.example/' }), requestDecision({ url: 'https://stl.quest/w/farm' })]).toEqual([
      { kind: 'external', url: 'https://evil.example/' },
      { kind: 'internal', url: 'https://stl.quest/w/farm' },
    ])
  })
})

describe('leftTheApp', () => {
  it('catches a web page outside the app that started loading in the web view', () => {
    expect(leftTheApp('https://accounts.example.com/oauth')).toBe(true)
  })

  it.each(['https://stl.quest/w/farm', 'about:blank', 'data:text/html,hi'])('leaves %s alone', (url) => {
    expect(leftTheApp(url)).toBe(false)
  })
})

describe('externalOpenStrategies', () => {
  it('tries the system for a web page, then the in-app browser', () => {
    expect(externalOpenStrategies('https://www.printables.com/')).toEqual(['system', 'in-app-browser'])
  })

  it.each(['mailto:help@stl.quest', 'tel:+441234567890'])('hands %s to the system alone', (url) => {
    expect(externalOpenStrategies(url)).toEqual(['system'])
  })
})

describe('isServerFailure', () => {
  it.each([500, 502, 503])('replaces the page with the error screen for %i', (status) => {
    expect(isServerFailure(status)).toBe(true)
  })

  it.each([200, 304, 404])('leaves the application its own page for %i', (status) => {
    expect(isServerFailure(status)).toBe(false)
  })
})

describe('applicationNavigationScript', () => {
  it('navigates the page to an internal address', () => {
    expect(applicationNavigationScript('https://stl.quest/w/farm')).toBe('window.location.assign("https://stl.quest/w/farm"); true;')
  })

  it('refuses an address outside the app', () => {
    expect(applicationNavigationScript('https://evil.example/')).toBeNull()
  })
})

describe('nativeDownloadUrl', () => {
  it('downloads a file of the app with the session', () => {
    expect(nativeDownloadUrl('https://stl.quest/api/files/r1')).toBe('https://stl.quest/api/files/r1')
  })

  it.each(['https://cdn.example/model.stl', 'https://stl.quest.evil.example/api/files/r1', 'blob:https://stl.quest/1'])(
    'never sends the session along with %s',
    (url) => {
      expect(nativeDownloadUrl(url)).toBeNull()
    },
  )
})

describe('SLICER_PROTOCOLS', () => {
  it('lists the scheme of every slicer the web opens a file in', async () => {
    // A path in a variable keeps the web's core out of the shell's typecheck, and Vitest still loads it.
    const core = '../../src/core/slicers.ts'
    const { SLICERS } = (await import(core)) as { SLICERS: { openUrl?: (fileUrl: string) => string }[] }
    const schemes = SLICERS.flatMap(({ openUrl }) => (openUrl ? [new URL(openUrl('https://stl.quest/f')).protocol] : []))
    expect(SLICER_PROTOCOLS).toEqual(schemes)
  })
})
