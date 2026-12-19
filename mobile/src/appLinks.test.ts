import { describe, expect, it } from 'vitest'
import { appLinkTarget } from './appLinks'

describe('appLinkTarget', () => {
  it('opens a page of the app that a link opened the app with', () => {
    expect(appLinkTarget('https://stl.quest/w/farm/board?request=r1')).toBe('https://stl.quest/w/farm/board?request=r1')
  })

  it.each([null, '', 'https://example.com/w/farm', 'stlquest://w/farm', 'exp+stl-quest://expo-development-client/?url=x'])(
    'leaves the app where it is for %s',
    (url) => {
      expect(appLinkTarget(url)).toBeNull()
    },
  )
})
