import { devices, type Browser, type Page } from '@playwright/test'
import { nativeUserAgent, type NativePlatform } from '../../src/contracts/nativeBridge'
import { expect } from './test'

type ShellWindow = Window & { shellMessages: unknown[] }
type Shell = { platform?: NativePlatform; capabilities?: string[] }

/** A browser context the page takes for the native shell, recording every message the page posts to it. */
async function openInShell(browser: Browser, baseURL: string, { platform = 'ios', capabilities = ['verified-auth-session'] }: Shell = {}) {
  const shell = nativeUserAgent({ version: '1.0.0', platform, capabilities })
  const context = await browser.newContext({ baseURL, userAgent: `${devices['Desktop Chrome'].userAgent} ${shell}` })
  await context.addInitScript(() => {
    const sent: unknown[] = []
    Object.assign(window, { shellMessages: sent, ReactNativeWebView: { postMessage: (message: string) => sent.push(JSON.parse(message)) } })
  })
  const page = await context.newPage()
  return { context, page, messages: () => page.evaluate(() => (window as unknown as ShellWindow).shellMessages) }
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
}

/** The shell's sign-in screen and account page offer passwords only, never Google, which a browser's pages offer. */
async function expectShellOffersNoProvider(browser: Browser, baseURL: string, email: string, password: string, shell?: Shell) {
  const { context, page } = await openInShell(browser, baseURL, shell)
  await page.goto('/sign-in')
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible()
  await expect(page.getByLabel('Password')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0)
  await signIn(page, email, password)
  await page.goto('/account')
  await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Link Google' })).toHaveCount(0)
  await context.close()
}

/**
 * A server without the keys to check that a sign-in comes from the real STL Quest app, which every self-hosted one is,
 * keeps the app on passwords: the shell gets no provider, and a super admin cannot turn provider sign-in on. Needs Google
 * enabled for sign-in, which the self-hosted e2e server takes from its environment.
 */
export async function expectUnboundServerKeepsShellOnPasswords(browser: Browser, owner: Page, baseURL: string, password: string) {
  await expectShellOffersNoProvider(browser, baseURL, 'owner@example.com', password)

  await owner.goto('/admin/integrations')
  const native = owner.getByRole('switch', { name: 'Allow provider sign-in in the mobile app' })
  await expect(native).not.toBeChecked()
  await expect(native).toBeDisabled()
  await expect(owner.getByText('Unavailable here', { exact: false })).toBeVisible()
}

/**
 * On a server that can check the app on iPhone, provider sign-in starts off, so the shell's pages offer no provider. Once a
 * super admin turns it on, every way to a provider (sign-in, an invite, and linking from the account page) asks an iPhone
 * shell that runs the verified sign-in for its system browser, instead of redirecting the web view, which providers refuse.
 * A shell on a platform the server cannot check, or one without the verified sign-in, still gets no provider.
 */
export async function expectPagesAskShellForProvider(browser: Browser, owner: Page, baseURL: string, email: string, password: string) {
  await expectShellOffersNoProvider(browser, baseURL, email, password)

  await owner.goto('/admin/integrations')
  const native = owner.getByRole('switch', { name: 'Allow provider sign-in in the mobile app' })
  await expect(native).not.toBeChecked()
  await expect(owner.getByText('comes from the real STL Quest app on iPhone.', { exact: false })).toBeVisible()
  await native.click()
  await expect(native).toBeChecked()

  await expectShellOffersNoProvider(browser, baseURL, email, password, { platform: 'android' })
  await expectShellOffersNoProvider(browser, baseURL, email, password, { capabilities: ['push'] })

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

  await page.goto('/sign-in')
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible()
  await google.click()
  await expect
    .poll(shell.messages)
    .toEqual([{ type: 'auth-session', action: 'sign-in', provider: 'google', next: '/', requestSignUp: false }])

  await signIn(page, email, password)
  await page.goto('/account')
  await page.getByRole('button', { name: 'Link Google' }).click()
  await expect
    .poll(shell.messages)
    .toEqual([
      {
        type: 'auth-session',
        action: 'link',
        provider: 'google',
        // The link names the intent the server recorded for this account.
        next: expect.stringMatching(/^\/account\?__native_auth_link=[\w-]{43}$/),
        requestSignUp: false,
      },
    ])
  await expect(page).toHaveURL(new URL('/account', baseURL).href)
  await shell.context.close()
}
