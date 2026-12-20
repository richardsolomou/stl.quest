import { devices, type Browser, type Page } from '@playwright/test'
import { nativeUserAgent } from '../../src/contracts/nativeBridge'
import { expect } from './test'

type ShellWindow = Window & { shellMessages: unknown[] }

/** A browser context the page takes for the native shell with `auth-session`, recording every message the page posts. */
async function openInShell(browser: Browser, baseURL: string) {
  const shell = nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: ['auth-session'] })
  const context = await browser.newContext({ baseURL, userAgent: `${devices['Desktop Chrome'].userAgent} ${shell}` })
  await context.addInitScript(() => {
    const sent: unknown[] = []
    Object.assign(window, { shellMessages: sent, ReactNativeWebView: { postMessage: (message: string) => sent.push(JSON.parse(message)) } })
  })
  const page = await context.newPage()
  return { context, page, messages: () => page.evaluate(() => (window as unknown as ShellWindow).shellMessages) }
}

/**
 * Native social sign-in starts off, so the shell's sign-in screen and account page offer no provider while a browser's do. Once a super
 * admin turns it on, every way to a provider (sign-in, an invite, and linking from the account page) asks the shell for its
 * system browser instead of redirecting the web view, which providers refuse. Needs Google enabled for sign-in, which the
 * self-hosted e2e server takes from its environment.
 */
export async function expectPagesAskShellForProvider(browser: Browser, owner: Page, baseURL: string, password: string) {
  const offShell = await openInShell(browser, baseURL)
  await offShell.page.goto('/')
  await expect(offShell.page.locator('form[data-hydrated="true"]')).toBeVisible()
  await expect(offShell.page.getByLabel('Password')).toBeVisible()
  await expect(offShell.page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0)
  await offShell.page.getByLabel('Email').fill('owner@example.com')
  await offShell.page.getByLabel('Password').fill(password)
  await offShell.page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(offShell.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
  await offShell.page.goto('/account')
  await expect(offShell.page.getByRole('button', { name: 'Change password' })).toBeVisible()
  await expect(offShell.page.getByRole('button', { name: 'Link Google' })).toHaveCount(0)
  await offShell.context.close()

  await owner.goto('/admin/integrations')
  const native = owner.getByRole('switch', { name: 'Allow provider sign-in in the mobile app' })
  await expect(native).not.toBeChecked()
  await expect(owner.getByText('Unsafe for now', { exact: false })).toBeVisible()
  await native.click()
  await expect(native).toBeChecked()

  await owner.goto('/settings/users')
  await owner.getByRole('button', { name: 'Invite user' }).click()
  await owner.getByRole('button', { name: 'Create invite link' }).click()
  const invite = new URL(await owner.locator('#invite-link').inputValue()).pathname
  const shell = await openInShell(browser, baseURL)
  const { page } = shell
  const google = page.getByRole('button', { name: 'Continue with Google' })

  await page.goto(invite)
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible()
  await google.click()
  await expect
    .poll(shell.messages)
    .toEqual([{ type: 'auth-session', action: 'sign-in', provider: 'google', next: invite, requestSignUp: true }])
  await expect(page).toHaveURL(new URL(invite, baseURL).href)

  await page.goto('/')
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible()
  await google.click()
  await expect
    .poll(shell.messages)
    .toEqual([{ type: 'auth-session', action: 'sign-in', provider: 'google', next: '/', requestSignUp: false }])

  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
  await page.goto('/account')
  await page.getByRole('button', { name: 'Link Google' }).click()
  await expect
    .poll(shell.messages)
    .toEqual([{ type: 'auth-session', action: 'link', provider: 'google', next: '/account', requestSignUp: false }])
  await expect(page).toHaveURL(new URL('/account', baseURL).href)
  await shell.context.close()
}
