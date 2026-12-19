import { describe, expect, it } from 'vitest'
import {
  APP_URL,
  applicationNavigationScript,
  classifyNavigation,
  externalOpenStrategies,
  isMainFrameHttpError,
  resolveApplicationUrl,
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
  ])('blocks %s', (url) => {
    expect(classifyNavigation(url)).toEqual({ kind: 'blocked' })
  })
})

describe('externalOpenStrategies', () => {
  it('opens a web page in the system and falls back to the in-app browser', () => {
    expect(externalOpenStrategies('https://www.printables.com/', true)).toEqual(['system', 'in-app-browser'])
  })

  it('still reaches a web page when no app can open it', () => {
    expect(externalOpenStrategies('https://www.printables.com/', false)).toEqual(['in-app-browser'])
  })

  it('has nowhere to open an email link without a mail app', () => {
    expect(externalOpenStrategies('mailto:help@stl.quest', false)).toEqual([])
  })
})

describe('isMainFrameHttpError', () => {
  it('fails the page when the page itself answers with an error', () => {
    expect(isMainFrameHttpError('https://stl.quest/w/farm#top', 502, 'https://stl.quest/w/farm')).toBe(true)
  })

  it('leaves the page when one of its resources fails', () => {
    expect(isMainFrameHttpError('https://stl.quest/api/model.stl', 404, 'https://stl.quest/w/farm')).toBe(false)
  })

  it('ignores a success and a page that has not started', () => {
    expect([
      isMainFrameHttpError('https://stl.quest/', 200, 'https://stl.quest/'),
      isMainFrameHttpError('https://stl.quest/', 500, null),
    ]).toEqual([false, false])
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
