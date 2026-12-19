import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'

test('someone without an account follows their request through its tracking link', async ({ page, browser, context }) => {
  test.setTimeout(120_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)

  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a print' })
  await dialog.getByRole('button', { name: 'Upload files' }).click()
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'tracked-box.stl', mimeType: 'model/stl', buffer: boxStl('tracked-box', 9, 9, 9) })
  await dialog.getByLabel('Name', { exact: true }).fill('tracked-box')
  await dialog.getByRole('button', { name: 'For someone without an account' }).click()
  await dialog.getByLabel('Their name').fill('Ada Visitor')
  await dialog.getByLabel('Their email').fill('ada@example')
  await dialog.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(dialog.getByText('Enter their name and a valid email.')).toBeVisible()
  await dialog.getByLabel('Their email').fill('Ada.Visitor@Example.com')
  await dialog.getByRole('button', { name: 'Add 1 print' }).click()
  const card = page.locator('button.card[data-request-name="tracked-box"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByLabel('Requested by Ada Visitor')).toBeVisible()

  await card.click()
  const details = page.getByRole('dialog', { name: 'tracked-box' })
  await expect(details.getByText('No account · ada.visitor@example.com')).toBeVisible()
  await details.getByRole('button', { name: 'Copy Tracking' }).click()
  const trackingUrl = await page.evaluate(() => navigator.clipboard.readText())
  expect(new URL(trackingUrl).pathname).toMatch(/^\/track\/[\w-]{43}$/)
  await page.keyboard.press('Escape')

  const visitor = await browser.newContext()
  const tracking = await visitor.newPage()
  await tracking.setViewportSize({ width: 390, height: 844 })
  const response = await tracking.goto(trackingUrl)
  expect(response?.headers()['x-robots-tag']).toBe('noindex, nofollow')
  await expect(tracking.getByText('tracked-box', { exact: true })).toBeVisible()
  await expect(tracking.locator('[data-stage-row="todo"]')).toContainText('1')
  await expect(tracking.getByText('Ada Visitor')).toHaveCount(0)
  // A workspace without an email logo shows its name, and the logo route has nothing to serve.
  expect((await visitor.request.get(`${trackingUrl.replace('/track/', '/api/track/')}/logo`)).status()).toBe(404)
  await screenshot(tracking, 'tracking-queued-phone')

  await dragCardToColumn(page, 'tracked-box', 'in_progress')
  await expect(page.locator('[data-status="in_progress"] button.card[data-request-name="tracked-box"]')).toBeVisible()
  // Coming back to the tab refetches the page's query, without a reload or a realtime connection.
  await tracking.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(tracking.locator('[data-stage-row="in_progress"]')).toContainText('1')
  await expect(tracking.locator('[data-stage-row="todo"]')).toContainText('0')
  await screenshot(tracking, 'tracking-printing-phone')

  const coverUrl = `${trackingUrl.replace('/track/', '/api/track/')}/cover`
  await expect.poll(async () => (await visitor.request.get(coverUrl)).status(), { timeout: 30_000 }).toBe(200)

  await card.click()
  await details.getByRole('button', { name: 'New link' }).click()
  await page.getByRole('alertdialog', { name: 'Replace the tracking link?' }).getByRole('button', { name: 'Replace link' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await details.getByRole('button', { name: 'Copy Tracking' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe(trackingUrl)

  const replaced = await tracking.goto(trackingUrl)
  expect(replaced?.status()).toBe(404)
  expect((await visitor.request.get(coverUrl)).status()).toBe(404)
  await expect(tracking.getByRole('heading', { name: 'Tracking link not found' })).toBeVisible()
  const malformed = await tracking.goto('/track/not-a-token')
  expect(malformed?.status()).toBe(404)
  await visitor.close()

  // Link mode takes the same contact fields; one sign-in serves the whole spec, since the sign-in limit is shared.
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const addDialog = page.getByRole('dialog', { name: 'Add a print' })
  await addDialog.getByRole('button', { name: 'Add from link' }).click()
  await addDialog.getByLabel('Title').fill('linked-clip')
  await addDialog.getByLabel('Source link').fill('https://example.com/models/clip')
  await addDialog.getByRole('button', { name: 'For someone without an account' }).click()
  await addDialog.getByLabel('Their name').fill('Robin Contact')
  await addDialog.getByLabel('Their email').fill('robin@example')
  await addDialog.getByRole('button', { name: 'Add to queue' }).click()
  await expect(addDialog.getByText('Enter their name and a valid email.')).toBeVisible()
  await addDialog.getByLabel('Their email').fill('robin@example.com')
  await addDialog.getByRole('button', { name: 'Add to queue' }).click()

  const linkedCard = page.locator('button.card[data-request-name="linked-clip"]')
  await expect(linkedCard.getByLabel('Requested by Robin Contact')).toBeVisible({ timeout: 30_000 })
})

async function dragCardToColumn(page: Page, name: string, status: string) {
  const source = page.locator(`button.card[data-request-name="${name}"]`)
  const target = page.locator(`[data-status="${status}"] .column-body`)
  await source.scrollIntoViewIfNeeded()
  await page.locator(`[data-status="${status}"].column-lane`).scrollIntoViewIfNeeded()
  const targetBox = await target.boundingBox()
  const sourceBox = await source.boundingBox()
  expect(targetBox).not.toBeNull()
  await source.dragTo(target, {
    sourcePosition: { x: sourceBox!.width / 2, y: sourceBox!.height / 2 },
    targetPosition: { x: targetBox!.width / 2, y: targetBox!.height / 2 },
  })
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}
