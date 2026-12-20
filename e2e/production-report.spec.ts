import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { e2eContainer, e2eDataRoot } from './fixtures/environment'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'

/**
 * Seeds the power-user farm into the running server's database from here. The production container writes its data
 * as its own user, so it first opens the data directory to this one.
 */
function seedPowerUser() {
  const docker = !process.env.PLAYWRIGHT_FAST_SERVER && !process.env.PLAYWRIGHT_DEV_SERVER
  if (docker) execFileSync('docker', ['exec', '-u', 'root', e2eContainer('main'), 'chmod', '-R', 'a+rwX', e2eDataRoot])
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/seedPowerUser.ts', '--reset'], {
    env: { ...process.env, DATA_DIR: path.join(e2eDataRoot, 'data'), PRINTS_DIR: path.join(e2eDataRoot, 'prints') },
    stdio: 'pipe',
  })
}

async function signInAsPowerUser(page: Page) {
  await page.goto('/sign-in')
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible()
  await page.getByLabel('Email').fill('power@stl.quest')
  await page.getByLabel('Password').fill('preview-preview-preview')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Board filters' })).toBeVisible()
}

function table(page: Page, id: string) {
  return page.locator(`table[data-report-table="${id}"]`)
}

test('reports throughput, lead time, and printers on a seeded print farm', async ({ page, browser, baseURL }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1280, height: 900 })
  // Sets the shared deployment up when this spec runs first, so the specs after it find their owner. Otherwise it
  // signs in only as the power user: sign-ins are rate limited per minute across the whole run.
  await page.goto('/')
  const setUp = page.getByRole('button', { name: 'Set up STL Quest' })
  await expect(setUp.or(page.getByRole('button', { name: 'Sign in', exact: true }))).toBeVisible()
  if (await setUp.isVisible()) await enterAdminWorkspace(page)

  seedPowerUser()
  const context = await browser.newContext({ baseURL })
  const farm = await context.newPage()
  await farm.setViewportSize({ width: 1280, height: 900 })
  await signInAsPowerUser(farm)
  await farm.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Report' }).click()
  await expect(farm).toHaveURL(/\/report$/)
  await expect(farm.getByRole('heading', { name: 'Report' })).toBeVisible()

  const throughput = farm.getByRole('group', { name: 'Throughput' })
  await expect(throughput.getByText('Requests received')).toBeVisible()
  await expect(throughput.locator('dd').first()).not.toHaveText(/^(0|—)$/)
  await expect(table(farm, 'lead-time').getByRole('row', { name: /Request to first copy Ready/ })).not.toContainText('—')
  await expect(table(farm, 'printers').locator('tbody tr')).toHaveCount(8)
  await expect(table(farm, 'printers').locator('tbody tr').first()).not.toContainText('—')
  await capture(farm, 'report-farm')

  await farm
    .getByRole('button', { name: /^\d+ more$/ })
    .first()
    .click()
  await expect(table(farm, 'printers').locator('tbody tr')).toHaveCount(27)

  const download = farm.waitForEvent('download')
  await farm.getByRole('group', { name: 'Printers' }).getByRole('button', { name: 'Export CSV' }).click()
  const csv = await download
  expect(csv.suggestedFilename()).toMatch(/^stl-quest-printers-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/)
  const lines = (await fs.readFile(await csv.path(), 'utf8')).trim().split('\r\n')
  expect(lines[0]).toBe('Printer,Hours,Runs,Failed runs,Failure rate,Utilisation')
  expect(lines).toHaveLength(28)

  await farm.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Last 7 days' }).click()
  await expect(farm).toHaveURL(/period=7-days/)
  await expect(throughput.locator('dd').first()).not.toHaveText(/^(0|—)$/)

  await farm.setViewportSize({ width: 390, height: 844 })
  await farm.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Last 30 days' }).click()
  await expect(table(farm, 'printers').locator('tbody tr')).not.toHaveCount(0)
  await capture(farm, 'report-farm-phone')
  await context.close()
})

async function capture(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(directory, `${name}-${scheme}.png`), fullPage: true })
  }
  await page.emulateMedia({ colorScheme: null })
}
