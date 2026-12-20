import fs from 'node:fs/promises'
import path from 'node:path'
import { request as httpRequest, type Locator, type Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'
const stepModel = await fs.readFile(path.join(import.meta.dirname, 'fixtures/step/cube-with-hole.step'))

test('converts a STEP model into the STL that the viewer, downloads, and slicer links use, and says when it cannot', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)

  await page.goto('/settings/printers')
  await page.getByRole('button', { name: 'Add printer', exact: true }).click()
  await page.getByRole('button', { name: 'Custom printer' }).click()
  const printerDialog = page.getByRole('dialog', { name: /printer/i })
  await printerDialog.getByRole('group', { name: 'Print type' }).getByRole('button', { name: 'Filament' }).click()
  await printerDialog.getByLabel('Name', { exact: true }).fill('STEP printer')
  const dialog = page.getByRole('dialog', { name: 'STEP printer' })
  await choose(dialog.getByRole('combobox', { name: 'Slicer' }), 'OrcaSlicer')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toHaveCount(0)

  // A STEP model has nothing a browser can draw until the asset worker tessellates it, and the staged file says so.
  await page.goto('/')
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const upload = page.getByRole('dialog', { name: 'Add a print' })
  await upload.getByRole('button', { name: 'Upload files' }).click()
  await upload.locator('input[type=file]').setInputFiles({ name: 'step-bracket.step', mimeType: 'model/step', buffer: stepModel })
  await expect(upload.getByText('a STEP model gets its preview once it is uploaded')).toBeVisible()
  await upload.getByLabel('Name').fill('step-bracket')
  const printType = upload.getByLabel('Print type for step-bracket')
  if (await printType.count()) await choose(printType, 'Filament')
  await upload.getByRole('button', { name: 'Add 1 print' }).click()
  const card = page.locator('button.card[data-request-name="step-bracket"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(() => card.locator('img[src*="/api/thumbs/"]').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 60_000 })
    .toBeGreaterThan(0)

  // A model this small gets no preview, so the viewer draws the tessellated mesh itself. The viewer can ask for it as soon
  // as the dialog opens, so the wait starts before the click.
  const meshLoad = page.waitForResponse((response) => response.url().includes('mesh=1') && response.status() === 200)
  await card.click()
  const requestDialog = page.getByRole('dialog', { name: 'step-bracket' })
  await expect(requestDialog.locator('.viewer canvas')).toBeVisible({ timeout: 30_000 })
  expect((await meshLoad).headers()['content-type']).toBe('model/stl')
  await expect(requestDialog.getByRole('link', { name: 'Download STL' })).toHaveAttribute('href', /mesh=1/)
  const original = page.waitForEvent('download')
  await requestDialog.getByRole('link', { name: 'Download model' }).click()
  expect((await original).suggestedFilename()).toMatch(/^SQ-\d+ step-bracket\.step$/)
  await screenshot(page, 'step-model-viewer')

  // With a slicer printer, the slicer download and the slicer link both hand over the STL, never the STEP file.
  await requestDialog.getByRole('button', { name: 'Edit' }).click()
  await choose(requestDialog.getByRole('combobox', { name: 'Printer', exact: true }), 'STEP printer')
  await requestDialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(requestDialog).toHaveCount(0)
  await card.click()
  const open = requestDialog.getByRole('button', { name: 'Open in OrcaSlicer' })
  await expect(open).toBeVisible()
  await screenshot(page, 'step-model-open-in-slicer')
  await page.evaluate(() => {
    const navigation = (window as unknown as { navigation: EventTarget }).navigation
    navigation.addEventListener('navigate', (event) => {
      const navigate = event as Event & { destination: { url: string } }
      if (!navigate.destination.url.startsWith('orcaslicer:')) return
      document.body.dataset.slicerUrl = navigate.destination.url
      event.preventDefault()
    })
  })
  await open.click()
  await expect(page.locator('body[data-slicer-url]')).toHaveCount(1)
  const slicerUrl = new URL((await page.locator('body').getAttribute('data-slicer-url'))!)
  const fileUrl = new URL(slicerUrl.searchParams.get('file')!)
  expect(fileUrl.origin).toBe(new URL(baseURL!).origin)
  const slicer = await httpRequest.newContext()
  const served = await slicer.get(fileUrl.href)
  expect(served.status()).toBe(200)
  expect(served.headers()['content-disposition']).toMatch(/^attachment; filename="SQ-\d+ step-bracket\.stl"$/)
  expect((await served.body()).subarray(0, 80).toString()).not.toContain('ISO-10303')
  await slicer.dispose()
  await page.keyboard.press('Escape')

  // A file the kernel cannot read says so on the request instead of converting forever. It shares the test above
  // because each sign-in counts against the sign-in rate limit that later specs in the shard also spend.
  await page.goto('/')
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  await upload.getByRole('button', { name: 'Upload files' }).click()
  await upload
    .locator('input[type=file]')
    .setInputFiles({ name: 'broken-step.step', mimeType: 'model/step', buffer: stepModel.subarray(0, 9_000) })
  await upload.getByLabel('Name').fill('broken-step')
  const brokenPrintType = upload.getByLabel('Print type for broken-step')
  if (await brokenPrintType.count()) await choose(brokenPrintType, 'Resin')
  await upload.getByRole('button', { name: 'Add 1 print' }).click()
  const brokenCard = page.locator('button.card[data-request-name="broken-step"]')
  await expect(brokenCard).toBeVisible({ timeout: 30_000 })

  await brokenCard.click()
  const brokenDialog = page.getByRole('dialog', { name: 'broken-step' })
  await expect(brokenDialog.getByText("we couldn't convert this STEP model")).toBeVisible({ timeout: 60_000 })
  await expect(brokenDialog.getByRole('link', { name: 'Download STL' })).toHaveCount(0)
  await expect(brokenDialog.getByRole('link', { name: 'Download model' })).toBeVisible()
  await screenshot(page, 'step-model-conversion-failed')
})

async function choose(select: Locator, option: string) {
  await select.click()
  await select.page().getByRole('option', { name: option, exact: true }).click()
  await expect(select).toContainText(option)
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  await page.waitForTimeout(400)
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`) })
}
