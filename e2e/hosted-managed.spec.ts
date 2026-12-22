import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { devices, type Page } from '@playwright/test'
import { nativeUserAgent } from '../src/contracts/nativeBridge'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { e2eContainer, e2eDataRoot } from './fixtures/environment'
import { expectPagesAskShellForProvider } from './fixtures/nativeShell'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'
const screenshots = path.join(process.cwd(), 'test-results/manual-inspection')

test.beforeAll(async () => {
  if (captureScreenshots) await fs.mkdir(screenshots, { recursive: true })
})

test('shares included storage across three hosted workspaces and enforces the ownership limit', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'The 3D-print queue you run yourself' })).toBeVisible()
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(220, 223, 221)')
  await expect(page.getByRole('main').getByRole('link', { name: 'Download on the App Store' }).first()).toHaveAttribute(
    'href',
    'https://apps.apple.com/app/stl-quest/id6849779639',
  )
  // The Android closed test only admits its testers' group, so Google Play opens the steps to join it.
  await page.getByRole('main').getByRole('button', { name: 'Get it on Google Play' }).first().click()
  const beta = page.getByRole('dialog', { name: 'Join the Android beta' })
  await expect(beta.getByRole('link', { name: /Open group/ })).toHaveAttribute(
    'href',
    'https://groups.google.com/g/stl-quest-android-beta/about',
  )
  await expect(beta.getByRole('link', { name: /Opt in/ })).toHaveAttribute('href', 'https://play.google.com/apps/testing/quest.stl')
  await page.keyboard.press('Escape')
  await expect(beta).toBeHidden()
  // On the smallest phone the steps scroll inside the dialog, so its title and Close button stay on screen.
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole('main').getByRole('button', { name: 'Get it on Google Play' }).first().click()
  await expect(beta.getByRole('heading', { name: 'Join the Android beta' })).toBeInViewport()
  await expect(beta.getByRole('button', { name: 'Close' })).toBeInViewport()
  await screenshot(page, 'hosted-android-beta-phone')
  await page.keyboard.press('Escape')
  await expect(beta).toBeHidden()
  await page.setViewportSize({ width: 1280, height: 720 })
  if (captureScreenshots) {
    // A full-page capture never scrolls, so lazy screenshots further down would stay blank, and an image the theme
    // (once the page's script flips `data-theme`) or width just revealed may not be decoded yet.
    const settleImages = () =>
      page.evaluate(() => {
        const images = [...document.querySelectorAll('img')]
        for (const image of images) image.loading = 'eager'
        return Promise.all(images.filter((image) => image.checkVisibility()).map((image) => image.decode().catch(() => undefined)))
      })
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
      await settleImages()
      await screenshot(page, `hosted-landing-${scheme}`, true)
      await page.setViewportSize({ width: 390, height: 844 })
      await settleImages()
      await screenshot(page, `hosted-landing-${scheme}-phone`, true)
      await page.setViewportSize({ width: 1280, height: 720 })
    }
    await page.emulateMedia({ colorScheme: 'light' })
  }
  await page.getByRole('main').getByRole('link', { name: 'Create a free workspace' }).first().click()
  await expect(page).toHaveURL('/sign-in?signup=true')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(220, 223, 221)')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.getByRole('button', { name: 'Set up STL Quest' }).click()
  await page.getByLabel('Name').fill('Hosted Owner')
  await page.getByLabel('Email').fill('hosted-owner@example.com')
  await page.getByLabel('Password').fill('correct-horse-battery-staple')
  await page.getByLabel('Password').press('Enter')

  await expect(page.getByText('Included storage', { exact: true })).toBeVisible()
  await expect(
    page.getByText(
      'Hosted by STL Quest. Your Free plan includes 1.0 GB total for models, previews, and thumbnails, shared across all your workspaces. Nothing else to configure.',
    ),
  ).toBeVisible()
  await screenshot(page, 'hosted-storage-onboarding')
  await page.getByRole('button', { name: 'Use included storage' }).click()
  await expect(page.getByRole('heading', { name: 'Add the printers you own' })).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  const appStrip = page.getByRole('complementary', { name: /STL Quest is also an app for your phone/ })
  await expect(appStrip.getByRole('link', { name: 'Download on the App Store' })).toBeVisible()
  await screenshot(page, 'hosted-board-app-strip')
  await appStrip.getByRole('button', { name: 'Not now' }).click()
  await expect(appStrip).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' })).toBeVisible()
  await expect(appStrip).toHaveCount(0)
  const storageIndicator = page.getByRole('button', { name: '1.0 GB storage available' })
  await expect(storageIndicator).toBeVisible()
  await storageIndicator.click()
  const storageUsage = page.getByText('of 1.0 GB used')
  await expect(storageUsage).toBeVisible()
  await expect(page.getByRole('link', { name: 'Upgrade to Supporter' })).toBeVisible()
  await screenshot(page, 'hosted-storage-indicator')
  await page.keyboard.press('Escape')
  await expect(storageUsage).toBeHidden()

  await page.getByRole('button', { name: 'Open account menu' }).click()
  await expect(page.getByRole('link', { name: 'Account', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Plan Free' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Hosted Owner' })).toHaveCount(0)
  await screenshot(page, 'hosted-account-menu')
  await page.keyboard.press('Escape')
  // Phones open a different menu button, so let this menu finish closing before the rail it belongs to disappears.
  await expect(page.getByRole('link', { name: 'Plan Free' })).toBeHidden()

  await page.setViewportSize({ width: 320, height: 720 })
  // The rail is hidden on phones, so the bottom bar carries the storage meter and its full-storage warning.
  await expect(page.getByRole('button', { name: /storage available/ })).toBeVisible()
  await page.getByRole('button', { name: 'Open account menu' }).click()
  await expect(page.getByRole('link', { name: 'Plan Free' })).toBeVisible()
  await screenshot(page, 'hosted-account-menu-mobile')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 720 })

  await page.goto('/plan')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: 'Plan' })).toBeVisible()
  await expect(main.getByText('The Free plan includes 1.0 GB of managed storage.')).toBeVisible()
  await expect(main.getByText('of 1.0 GB used')).toBeVisible()
  await expect(main.getByText('Available', { exact: true })).toBeVisible()
  await expect(main.getByText('Change plan', { exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Choose Supporter' })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Choose Pro' })).toBeVisible()
  await screenshot(page, 'hosted-plan-page', true)

  // The plan moved off the account page, which now only covers profile and sign-in.
  await page.goto('/account')
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
  await expect(page.getByText('Change plan', { exact: true })).toHaveCount(0)
  await screenshot(page, 'hosted-account-page', true)

  await page.goto('/settings/storage')
  await expect(page.getByRole('group', { name: 'Location' })).toBeVisible()
  await expect(page.getByText('0 B used or reserved')).toBeVisible()
  await expect(page.getByText('1.0 GB available')).toBeVisible()
  await screenshot(page, 'hosted-shared-storage', true)
  await page.getByRole('button', { name: /S3-compatible bucket/ }).click()
  await expect(page.getByRole('heading', { name: 'Switch to an S3-compatible bucket' })).toBeVisible()
  await page.getByLabel('Provider').click()
  await page.getByRole('option', { name: 'Custom S3-compatible' }).click()
  await page.getByLabel('S3 endpoint').fill('https://abandoned.example.com')
  await page.getByRole('button', { name: 'All storage options' }).click()
  await page.getByRole('button', { name: /Remote folder over WebDAV/ }).click()
  await expect(page.getByRole('heading', { name: 'Switch to a remote folder' })).toBeVisible()
  await expect(page.getByLabel('WebDAV endpoint')).toHaveValue('')
  await page.getByRole('button', { name: 'All storage options' }).click()
  await expect(page.getByRole('button', { name: 'Edit current storage' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByLabel('Workspace name').fill('Second workshop')
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
  await expect(page).toHaveURL('/')
  await expect(page.getByText('Second workshop', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use included storage' })).toBeVisible()
  await page.getByRole('button', { name: 'Use included storage' }).click()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await page.goto('/settings/storage')
  await expect(page.getByText('Hosted by STL Quest. Your account’s storage is shared across every workspace using it.')).toBeVisible()
  await expect(page.getByText('Models go to Local storage.')).toHaveCount(0)

  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByLabel('Workspace name').fill('Third workshop')
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
  await expect(page.getByText('Third workshop', { exact: true })).toBeVisible()
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Use included storage' })).toBeVisible()
  await page.getByRole('button', { name: 'Use included storage' }).click()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(page.getByLabel('1 person viewing this board')).toBeVisible()
  await page.getByRole('button', { name: 'Open account menu' }).click()
  await expect(page.getByRole('button', { name: '3 workspace limit reached' })).toBeDisabled()
  await screenshot(page, 'hosted-workspace-limit', true)
  await page.keyboard.press('Escape')

  // Uploads land on the shared allowance, so put different amounts in two workspaces and check the
  // plan page attributes them separately.
  await page.keyboard.press('Escape')
  await upload(page, 'third-workshop-model')
  await upload(page, 'third-workshop-spare')
  await page.goto('/account')
  await switchWorkspace(page, "Hosted Owner's workspace")
  await expect(page).toHaveURL('/')
  await upload(page, 'owner-workspace-model')

  // One allowance is shared, so the plan page has to account for every entitled workspace.
  await page.goto('/plan')
  // Streamed SSR briefly keeps a hidden copy of the page, so query through the accessibility tree.
  const allowance = page.getByRole('group', { name: 'Free' })
  for (const workspace of ["Hosted Owner's workspace", 'Second workshop', 'Third workshop']) {
    await expect(allowance.getByText(workspace, { exact: true })).toBeVisible()
  }
  await expect(allowance.getByText('Available', { exact: true })).toBeVisible()
  await expect(allowance.getByText('of 1.0 GB used')).toBeVisible()
  await screenshot(page, 'hosted-plan-shared-allowance', true)

  // The allowance belongs to the account, so the rail reports it away from the board too.
  for (const route of ['/plan', '/account', '/settings/storage']) {
    await page.goto(route)
    await expect(page.getByRole('button', { name: /storage available/ })).toBeVisible()
  }
  await expect(page.getByRole('link', { name: 'Storage settings' })).toHaveCount(0)
  await page.goto('/plan')
  await page.getByRole('button', { name: /storage available/ }).click()
  await expect(page.getByText('Included storage', { exact: true })).toBeVisible()
  await screenshot(page, 'hosted-allowance-off-board')
})

test('lets a hosted user find the public deletion page and delete their own account', async ({ page }) => {
  await page.goto('/delete-account')
  await expect(page.getByRole('heading', { name: 'Delete your account' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What is deleted' })).toBeVisible()
  await screenshot(page, 'hosted-delete-account-page', true)

  await page.goto('/sign-in?signup=true')
  // The owner signed up first, so this visitor creates an account rather than setting up the installation.
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByLabel('Name').fill('Leaving Maker')
  await page.getByLabel('Email').fill('leaving-maker@example.com')
  await page.getByLabel('Password').fill('correct-horse-battery-staple')
  await page.getByLabel('Password').press('Enter')
  await page.getByRole('button', { name: 'Use included storage' }).click()
  await page.getByRole('button', { name: 'Skip for now' }).click()

  await page.goto('/account')
  const section = page.getByRole('group', { name: 'Delete account' })
  await section.getByRole('button', { name: 'Delete account' }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete your account?' })
  await expect(dialog.getByText("Workspaces only you use are deleted with it: Leaving Maker's workspace.")).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Delete account' })).toBeDisabled()
  await dialog.getByLabel('Email address').fill('leaving-maker@example.com')
  await screenshot(page, 'hosted-delete-account-dialog')
  await dialog.getByRole('button', { name: 'Delete account' }).click()

  await expect(page.getByRole('heading', { name: 'The 3D-print queue you run yourself' })).toBeVisible()
  await page.goto('/sign-in')
  await page.getByLabel('Email').fill('leaving-maker@example.com')
  await page.getByLabel('Password').fill('correct-horse-battery-staple')
  await page.getByLabel('Password').press('Enter')
  await expect(page.getByText('Email or password is incorrect.')).toBeVisible()
})

test('lets a super admin allow provider sign-in in the app on a platform the server can check', async ({ browser, baseURL, page }) => {
  await makeSuperAdmin('hosted-owner@example.com')
  await page.goto('/sign-in')
  await page.getByLabel('Email').fill('hosted-owner@example.com')
  await page.getByLabel('Password').fill('correct-horse-battery-staple')
  await page.getByLabel('Password').press('Enter')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
  await expectPagesAskShellForProvider(browser, page, baseURL!, 'hosted-owner@example.com', 'correct-horse-battery-staple')
})

test.describe('inside the native app', () => {
  // The shell appends its token to the web view's own user agent; app store rules forbid selling plans outside their billing.
  test.use({
    userAgent: `${devices['Desktop Chrome'].userAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities: [] })}`,
  })

  test('hides every plan, price, and upgrade link', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'The 3D-print queue you run yourself' })).toHaveCount(0)
    await expect(page.getByText('/month')).toHaveCount(0)
    await page.goto('/home')
    await expect(page).toHaveURL('/')
    await expect(page.getByText('/month')).toHaveCount(0)
    await screenshot(page, 'native-front-door')

    await page.goto('/sign-in?signup=true')
    await page.getByRole('button', { name: /^(Set up STL Quest|Create account)$/ }).click()
    await page.getByLabel('Name').fill('Native Owner')
    await page.getByLabel('Email').fill('native-owner@example.com')
    await page.getByLabel('Password').fill('correct-horse-battery-staple')
    await page.getByLabel('Password').press('Enter')
    await page.getByRole('button', { name: 'Use included storage' }).click()
    await page.getByRole('button', { name: 'Skip for now' }).click()
    await expect(page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Download on the App Store' })).toHaveCount(0)

    // The allowance a user bought on the web still shows; only the way to buy more goes.
    await page.getByRole('button', { name: '1.0 GB storage available' }).click()
    await expect(page.getByText('of 1.0 GB used')).toBeVisible()
    await expect(page.getByRole('link', { name: /Upgrade to|View plan/ })).toHaveCount(0)
    await screenshot(page, 'native-storage-indicator')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await expect(page.getByRole('link', { name: 'Account', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: /^Plan/ })).toHaveCount(0)
    await screenshot(page, 'native-account-menu')
    await page.keyboard.press('Escape')

    await page.goto('/plan')
    await expect(page).toHaveURL('/account')
    await expect(page.getByRole('link', { name: 'Plan', exact: true })).toHaveCount(0)
    await screenshot(page, 'native-account-page', true)
  })
})

// Popovers fade in, so settle before capturing and freeze animations to avoid half-drawn panels.
async function screenshot(page: Page, name: string, fullPage = false) {
  if (!captureScreenshots) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(screenshots, `${name}.png`), fullPage, animations: 'disabled' })
}

/** A hosted deployment claims no super admin at sign-up, so the operator grants the role in the database, as here. */
async function makeSuperAdmin(email: string) {
  const script = [
    "const path=require('node:path');const {DatabaseSync}=require('node:sqlite')",
    'const [dataDir,email]=process.argv.slice(1)',
    "const db=new DatabaseSync(path.join(dataDir,'stlquest.sqlite'));db.exec('PRAGMA busy_timeout=5000')",
    "if(db.prepare(\"UPDATE user SET role='super_admin' WHERE email=?\").run(email).changes!==1)throw new Error('no such user')",
  ].join(';')
  const args = ['-e', script, path.join(`${e2eDataRoot}-hosted`, 'data'), email]
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) await promisify(execFile)('node', args)
  else await promisify(execFile)('docker', ['exec', e2eContainer('hosted'), 'node', ...args])
}

async function upload(page: Page, name: string) {
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  await expect(page.getByRole('dialog', { name: 'Add a print' })).toBeVisible()
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page.locator('input[type=file]').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: boxStl(name, 10, 10, 10) })
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(page.locator(`button.card[data-request-name="${name}"]`)).toBeVisible({ timeout: 30_000 })
}

async function switchWorkspace(page: Page, name: string) {
  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name }).click()
  await expect(page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' })).toBeVisible({
    timeout: 30_000,
  })
}
