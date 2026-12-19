import fs from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1' || process.env.CAPTURE_SCREENSHOTS === '1'

test('explains model loads and uploads that fail instead of leaving them stuck', async ({ page }) => {
  test.setTimeout(90_000)
  // The model viewer gives up on a stalled load after 20 seconds; a controlled clock skips that wait instead of sitting it out.
  await page.clock.install()
  await enterAdminWorkspace(page)
  const modelName = 'stalled-model'
  await upload(page, modelName)

  // Regression: a stalled model fetch must surface an error with a retry instead of
  // sitting on "loading model…" forever and leaving the modal dead to clicks.
  await page.route('**/api/files/**', () => {}) // never fulfils — simulates a hung asset-store read
  await requestCard(page, modelName).click()
  await expect(page.getByText('loading model…')).toBeVisible()
  // The modal's controls stay usable while the model load is in flight.
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled()
  await expect(page.getByText("couldn't load this model")).toHaveCount(0)
  await page.clock.fastForward(20_000)
  await expect(page.getByText("couldn't load this model")).toBeVisible()
  const retryModel = page.getByRole('button', { name: 'retry' })
  await expect(retryModel).toBeVisible()
  await screenshot(page, 'stl-viewer-load-error')
  // Retrying re-initiates the load — still stalled here, so it returns to the loading state.
  await retryModel.click()
  await expect(page.getByText('loading model…')).toBeVisible()
  await page.unroute('**/api/files/**')
  // The modal still responds to input despite the failed load.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0)

  await page.route('**/api/upload', async (route) => {
    await route.fulfill({
      status: 423,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'storage migration is in progress — uploads are temporarily paused' }),
    })
  })
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'paused-upload.stl', mimeType: 'model/stl', buffer: boxStl('paused-upload', 10, 10, 10) })
  await choosePrintTypeIfAsked(page, 'paused-upload')
  await page.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(page.getByText('Uploads are paused while storage is moving. Wait for the migration to finish.')).toBeVisible({
    timeout: 15_000,
  })
  await screenshot(page, 'upload-paused-during-migration')
  await page.unroute('**/api/upload')
  await discardDraft(page)

  // A file moved away mid-upload fails with an explanation, and its upload is deleted so it frees the owner's slot.
  const movingModel = test.info().outputPath('moved-upload.stl')
  await fs.writeFile(movingModel, boxStl('moved-upload', 10, 10, 10))
  await page.route('**/api/upload/*', async (route) => {
    if (route.request().method() !== 'PATCH') return await route.continue()
    await fs.rename(movingModel, `${movingModel}.moved`).catch(() => undefined)
    await route.abort('connectionreset')
  })
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page.locator('input[type=file]').setInputFiles(movingModel)
  await choosePrintTypeIfAsked(page, 'moved-upload')
  const deleted = page.waitForRequest((request) => request.method() === 'DELETE' && request.url().includes('/api/upload/'))
  await page.getByRole('button', { name: 'Add 1 print' }).click()
  await deleted
  const movedMessage = page.getByText('This file was moved, renamed, or changed after you added it. Remove it and add it again.')
  await expect(movedMessage).toBeVisible({ timeout: 30_000 })
  await movedMessage.scrollIntoViewIfNeeded()
  await screenshot(page, 'upload-file-moved')
  await page.unroute('**/api/upload/*')
  await discardDraft(page)

  // A model the browser cannot render keeps its placeholder, which names the model's own format.
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'unreadable.obj', mimeType: 'model/obj', buffer: Buffer.from('v 0 0 0\nf 1 2 3\n') })
  await expect(page.getByRole('dialog', { name: 'Add a print' }).getByText('obj', { exact: true })).toBeVisible()
  await discardDraft(page)

  // Leave the shared board as the other isolated specs expect to find it.
  await requestCard(page, modelName).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page
    .getByRole('alertdialog', { name: `Delete 1 copy of “${modelName}”?` })
    .getByRole('button', { name: 'Delete copy' })
    .click()
  await expect(requestCard(page, modelName)).toHaveCount(0)
})

function requestCard(page: Page, name: string) {
  return page.locator('button.card').filter({ hasText: name })
}

async function upload(page: Page, name: string) {
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a print' })
  await dialog.getByRole('button', { name: 'Upload files' }).click()
  await dialog.locator('input[type=file]').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: boxStl(name, 10, 10, 10) })
  await dialog.getByLabel('Name').fill(name)
  await choosePrintTypeIfAsked(page, name)
  await dialog.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(requestCard(page, name)).toBeVisible({ timeout: 30_000 })
}

/** A workspace whose printers make more than one print type asks which each new model is. */
async function choosePrintTypeIfAsked(page: Page, name: string) {
  const printType = page.getByLabel(`Print type for ${name}`)
  if (await printType.count()) await choose(printType, 'Resin')
}

async function discardDraft(page: Page) {
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('alertdialog', { name: 'Discard this draft?' }).getByRole('button', { name: 'Discard' }).click()
}

async function choose(picker: Locator, option: string) {
  await picker.click()
  await picker.page().getByRole('option', { name: option, exact: true }).click()
  await expect(picker).toContainText(option)
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}
