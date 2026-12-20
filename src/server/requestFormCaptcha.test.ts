import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readRequestFormCaptcha, REQUEST_FORM_CAPTCHA_SETTING, saveRequestFormCaptcha } from './requestFormCaptcha'

describe('request form captcha keys', () => {
  const settings = new Map<string, unknown>()
  const repository = {
    getSetting: async <T>(key: string) => settings.get(key) as T | undefined,
    setSetting: async (key: string, value: unknown) => void settings.set(key, value),
    deleteSetting: async (key: string) => void settings.delete(key),
  }

  beforeEach(() => {
    settings.clear()
    vi.stubEnv('INTEGRATIONS_ENCRYPTION_KEY', crypto.randomBytes(32).toString('base64url'))
  })
  afterEach(() => vi.unstubAllEnvs())

  it('stores both keys encrypted, so the secret never sits in the settings as text', async () => {
    await saveRequestFormCaptcha(repository, { siteKey: '0x4AAAAAAAsite', secretKey: '0x4AAAAAAAsecret' })

    expect(JSON.stringify(settings.get(REQUEST_FORM_CAPTCHA_SETTING))).not.toContain('0x4AAAAAAAsecret')
    expect(await readRequestFormCaptcha(repository)).toEqual({ siteKey: '0x4AAAAAAAsite', secretKey: '0x4AAAAAAAsecret' })
  })

  it('stops asking for a captcha once its keys are removed', async () => {
    await saveRequestFormCaptcha(repository, { siteKey: 'site', secretKey: 'secret' })
    await saveRequestFormCaptcha(repository, undefined)

    expect(settings.has(REQUEST_FORM_CAPTCHA_SETTING)).toBe(false)
    expect(await readRequestFormCaptcha(repository)).toBeUndefined()
  })
})
