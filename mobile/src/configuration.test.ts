import { describe, expect, it } from 'vitest'
import appConfig from '../app.json'
import packageMetadata from '../package.json'

describe('mobile application configuration', () => {
  it('keeps the store version and package version in step', () => {
    expect(packageMetadata.version).toBe(appConfig.expo.version)
  })

  it("explains the camera, which iOS's file picker offers for an upload and closes the app over without a reason", () => {
    expect(appConfig.expo.ios.infoPlist).toHaveProperty('NSCameraUsageDescription', expect.stringMatching(/\S/))
  })
})
