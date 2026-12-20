import type { Repository } from '../core/types'
import { decryptSetting, encryptSetting, type EncryptedSetting } from './integrations'

/** The workspace's Turnstile keys, encrypted together; the site key is public, the secret only ever leaves for Turnstile. */
export const REQUEST_FORM_CAPTCHA_SETTING = 'request-form-captcha-encrypted'

export type RequestFormCaptcha = { siteKey: string; secretKey: string }

/** The workspace's captcha keys while its form asks for a captcha, or undefined when it does not. */
export async function readRequestFormCaptcha(repository: Pick<Repository, 'getSetting'>) {
  const stored = await repository.getSetting<EncryptedSetting>(REQUEST_FORM_CAPTCHA_SETTING)
  return stored && decryptSetting<RequestFormCaptcha>(stored)
}

/** Stores the workspace's captcha keys, or removes them, which stops the form asking for a captcha. */
export async function saveRequestFormCaptcha(
  repository: Pick<Repository, 'setSetting' | 'deleteSetting'>,
  keys: RequestFormCaptcha | undefined,
) {
  if (keys) await repository.setSetting(REQUEST_FORM_CAPTCHA_SETTING, encryptSetting(keys))
  else await repository.deleteSetting(REQUEST_FORM_CAPTCHA_SETTING)
}
