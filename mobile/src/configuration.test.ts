import { describe, expect, it } from 'vitest'
import appConfig from '../app.json'
import packageMetadata from '../package.json'

describe('mobile application configuration', () => {
  it('keeps the store version and package version in step', () => {
    expect(packageMetadata.version).toBe(appConfig.expo.version)
  })
})
