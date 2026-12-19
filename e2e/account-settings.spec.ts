import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './fixtures/test'

const screenshots = path.join(process.cwd(), 'test-results/manual-inspection')
const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1' || process.env.CAPTURE_SCREENSHOTS === '1'
// The build id of `movePrintGroupItem` in src/server/fns.ts, which tabs opened before v1.40.4 still call.
const removedServerFunction = '/_serverFn/7ff295b7f37b28260094a8b9cee1d4ea2d693733d0b923c843d4573984460b6a'

test.beforeAll(async () => {
  if (captureScreenshots) await fs.mkdir(screenshots, { recursive: true })
})

test('manages profile details through the protected account surface', async ({ page }) => {
  const initializationWarnings: string[] = []
  page.on('console', (message) => {
    if (/already loaded elsewhere|already initialized PostHog/.test(message.text())) initializationWarnings.push(message.text())
  })
  await page.goto('/')
  const setup = page.getByRole('button', { name: 'Set up STL Quest' })
  if (await setup.isVisible()) {
    await setup.click()
    await page.getByLabel('Name').fill('Owner')
    await page.getByLabel('Email').fill('owner@example.com')
    await page.getByLabel('Password').fill('correct-horse-battery-staple')
    await page.getByLabel('Password').press('Enter')
    await page.getByRole('button', { name: 'Use this folder' }).click()
    await page.getByRole('button', { name: 'Skip for now' }).click()
  } else {
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByLabel('Email').fill('owner@example.com')
    await page.getByLabel('Password').fill('correct-horse-battery-staple')
    await page.getByLabel('Password').press('Enter')
  }
  // Onboarding renders its own account menu, so wait for the board shell before opening one.
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()

  if (process.env.PLAYWRIGHT_TELEMETRY === '1') {
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some(
            (key) =>
              key.startsWith('ph_') && key.endsWith('_posthog') && JSON.parse(localStorage.getItem(key) ?? '{}').$initialization_time,
          ),
        ),
      )
      .toBe(true)
  }
  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct-horse-battery-staple')
  await page.getByLabel('Password').press('Enter')
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
  expect(initializationWarnings).toEqual([])

  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name: 'Reveal email address' }).click()
  await expect(page.getByRole('button', { name: 'owner@example.com' })).toBeVisible()
  await expect(page).not.toHaveURL(/\/account$/)

  await page.goto('/account')
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
  const protectedEmail = page.getByRole('button', { name: 'Reveal email address' })
  const protectedEmailText = protectedEmail.locator('span').last()
  await expect(protectedEmailText).toHaveCSS('filter', /blur\(5px\)/)
  if (captureScreenshots) await page.screenshot({ path: path.join(screenshots, 'account-email-protected.png'), fullPage: true })
  await protectedEmail.click()
  await expect(page.getByRole('button', { name: 'owner@example.com' }).locator('span').last()).toHaveCSS('filter', 'none')
  await expect(page.getByRole('button', { name: 'Remove password' })).toBeDisabled()
  await page.getByRole('button', { name: 'Edit profile' }).click()
  const profileDialog = page.getByRole('dialog', { name: 'Edit profile' })
  await profileDialog.getByLabel('Name').fill('   ')
  await profileDialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(profileDialog.getByText('Name is required.')).toBeVisible()
  if (captureScreenshots) await page.screenshot({ path: path.join(screenshots, 'account-profile-validation.png'), fullPage: true })

  await profileDialog.getByLabel('Name').fill('Owner Updated')
  await profileDialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(profileDialog).toHaveCount(0)
  await expect(page.getByText('Owner Updated', { exact: true })).toBeVisible()

  const printsReady = page.getByRole('switch', { name: 'Prints ready' })
  await expect(printsReady).toBeChecked()
  await printsReady.click()
  await expect(printsReady).not.toBeChecked()
  if (captureScreenshots) await page.screenshot({ path: path.join(screenshots, 'account-notifications.png'), fullPage: true })
  await page.reload()
  await expect(page.getByRole('switch', { name: 'Prints ready' })).not.toBeChecked()

  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('combobox', { name: 'Theme' }).click()
  await page.getByRole('option', { name: 'Light' }).click()
  await expect(html).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(220, 223, 221)')
  if (captureScreenshots) await page.screenshot({ path: path.join(screenshots, 'account-light-theme.png'), fullPage: true })
  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'light')

  await page.getByRole('combobox', { name: 'Interface language' }).click()
  await page.getByRole('option', { name: 'Français' }).click()
  await expect(page.getByRole('heading', { name: 'Compte', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Compte', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr')
  if (captureScreenshots) await page.screenshot({ path: path.join(screenshots, 'account-language-french.png'), fullPage: true })
  await page.getByRole('combobox', { name: 'Langue de l’interface' }).click()
  await page.getByRole('option', { name: /^Langue du navigateur/ }).click()
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()

  // A tab opened before a release keeps calling server functions by id, including ones the release removed.
  await page.route('**/_serverFn/*', (route) =>
    route.request().method() === 'POST'
      ? route.continue({ url: new URL(removedServerFunction, route.request().url()).href })
      : route.fallback(),
  )
  await page.getByRole('switch', { name: 'Prints ready' }).click()
  await expect(page.locator('[data-sonner-toast]', { hasText: 'STL Quest has been updated. Refresh the page to continue.' })).toBeVisible()
  await expect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme', 'light')
  await expect(page.getByRole('switch', { name: 'Prints ready' })).not.toBeChecked()
  await page.unroute('**/_serverFn/*')

  await page.getByRole('combobox', { name: 'Theme' }).click()
  await page.getByRole('option', { name: 'Match system' }).click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(html).toHaveAttribute('data-theme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })

  expect((await page.request.post('/api/auth/change-email', { data: { newEmail: 'attacker@example.com' } })).status()).toBe(404)
  expect((await page.request.post('/api/auth/unlink-account', { data: { providerId: 'credential' } })).status()).toBe(404)
})
