import { describe, expect, it } from 'vitest'
import appConfig from '../app.json'

describe('mobile application configuration', () => {
  it('takes its store version from the package, which a @stl.quest/mobile changeset bumps', () => {
    expect(appConfig.expo).not.toHaveProperty('version')
  })
})
