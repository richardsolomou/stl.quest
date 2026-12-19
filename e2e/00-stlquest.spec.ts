import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { createAssetKey } from '../src/core/assetKeys'
import { e2eContainer, e2eDataRoot } from './fixtures/environment'
import { expectTablesFitWidth, expectWithinViewportWidth } from './fixtures/layout'
import { slicedPlateFile } from './fixtures/slicedPlate'
import { boxStl } from './fixtures/stl'

// A 1×1 red PNG: enough for the browser to decode and redraw as a cover.
const COVER_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

const email = 'owner@example.com'
const password = 'correct-horse-battery-staple'
const screenshots = path.join(process.cwd(), 'test-results/manual-inspection')
const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1' || process.env.CAPTURE_SCREENSHOTS === '1'
const execFileAsync = promisify(execFile)

test.beforeAll(async () => {
  if (captureScreenshots) await fs.mkdir(screenshots, { recursive: true })
})

test('manages a fair print queue and assigns work to printers', async ({ page }) => {
  test.setTimeout(180_000)
  const multipleSelectionModifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  const printerName = 'Resin Station With A Long Descriptive Name'
  await optimizePageForE2E(page)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Get source code' })).toHaveAttribute(
    'href',
    'https://github.com/richardsolomou/stl.quest/tree/main',
  )
  await screenshot(page, 'auth-source-offer')
  await page.getByRole('button', { name: 'Set up STL Quest' }).click()
  await page.getByLabel('Name').fill('Owner')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByLabel('Password').press('Enter')

  await expect(page.getByText('STL Quest has been updated. Refresh to use the latest version.')).toHaveCount(0)
  const storageHeading = page.getByRole('heading', { name: 'Choose where your models live' })
  await expect(storageHeading).toBeVisible()
  expect((await storageHeading.boundingBox())?.y).toBeGreaterThanOrEqual(0)
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)
  await screenshot(page, 'storage-provider-picker')
  const storageFooter = page.getByText('Storage can move later from Settings.')
  await page.locator('main').evaluate((scroller) => scroller.scrollTo({ top: scroller.scrollHeight }))
  const storageFooterBox = await storageFooter.boundingBox()
  expect(storageFooterBox && storageFooterBox.y + storageFooterBox.height).toBeLessThanOrEqual(720)
  // Scrolled to the end, the card still clears the viewport edge, so neither end of a tall step is ever flush against it.
  const storageCardBox = await page.locator('[data-slot="card"]').boundingBox()
  expect(storageCardBox && storageCardBox.y + storageCardBox.height).toBeLessThan(720)
  await screenshot(page, 'storage-provider-picker-footer')
  // A super admin is the administrator, so an unregistered provider offers its one-time setup rather than being withheld.
  await expect(page.getByText('Consumer cloud storage')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Box', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'OneDrive' }).click()
  await expect(page.getByRole('button', { name: 'Connect my OneDrive' })).toBeDisabled()
  await page.getByRole('button', { name: 'Set up the OneDrive app' }).click()
  const cloudAppDialog = page.getByRole('dialog', { name: 'Set up the OneDrive app' })
  await expect(cloudAppDialog.getByText('Any Entra ID Tenant + Personal Microsoft accounts', { exact: false })).toBeVisible()
  await expect(cloudAppDialog.getByText('/api/storage/onedrive/callback')).toBeVisible()
  await screenshot(page, 'cloud-app-setup-from-storage')
  await cloudAppDialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'All storage options' }).click()
  await page.getByRole('button', { name: 'Pick another folder' }).click()
  await expect(page.getByRole('heading', { name: 'Set up a folder on this server' })).toBeVisible()
  const onboardingFolder = page.getByLabel('Folder')
  const defaultFolder = await onboardingFolder.inputValue()
  const populatedFolder = path.join(e2eDataRoot, 'onboarding-populated')
  await fs.mkdir(populatedFolder, { recursive: true })
  await fs.chmod(populatedFolder, 0o777)
  await fs.writeFile(path.join(populatedFolder, 'existing.txt'), 'existing')
  await onboardingFolder.fill(populatedFolder)
  await page.getByRole('button', { name: 'Save and continue' }).click()
  const onboardingReview = page.getByRole('alertdialog', { name: 'That folder is not empty' })
  await expect(onboardingReview).toBeVisible()
  await onboardingReview.getByRole('button', { name: 'Cancel' }).click()
  await onboardingFolder.fill(defaultFolder)
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('Connection verified')).toBeVisible()
  await screenshot(page, 'storage-onboarding-verified')
  await page.getByRole('button', { name: 'Save and continue' }).click()
  await expect(page.getByRole('heading', { name: 'Add the printers you own' })).toBeVisible()
  await expect(page.getByText('Step 2 of 2')).toBeVisible()
  // Saved storage is not a one-way door: the printers step goes back, and the storage step offers to keep what is already set.
  await page.getByRole('button', { name: 'Back to storage' }).click()
  await expect(page.getByRole('heading', { name: 'Change where your models live' })).toBeVisible()
  await expect(page.getByText(defaultFolder, { exact: true })).toBeVisible()
  await screenshot(page, 'storage-reopened')
  await page.getByRole('button', { name: 'Keep this and continue' }).click()
  await expect(page.getByRole('heading', { name: 'Add the printers you own' })).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(page.getByRole('heading', { name: 'Your production queue is ready' })).toBeVisible()
  // Skipping printers is a recorded decision, so reloading must not ask for them again.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Your production queue is ready' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Add the printers you own' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Calculator' }).click()
  await expect(page.getByRole('heading', { name: 'Print calculator' })).toBeVisible()
  await expect(page.locator('main')).toHaveCSS('overscroll-behavior', 'none')
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(
    await page.evaluate(() => document.documentElement.clientHeight),
  )
  // Rates that were never saved are the defaults, and anything not picked or owned is priced at a typical value.
  const roughQuote = page.getByRole('group', { name: 'Rough quote' })
  await expect(roughQuote).toContainText('Labour €15/h · failure allowance 10% · markup 50%defaults')
  await expect(page.getByRole('combobox', { name: 'Material' })).toContainText('Typical resin · €50.00/L')
  await roughQuote.getByRole('button', { name: 'Try a typical job' }).click()
  await expect(page.getByLabel('Expected material')).toHaveValue('60')
  await expect(page.getByText('≈ 66 g at 1.1 g/mL')).toBeVisible()
  await expect(roughQuote.getByText('€11.99', { exact: true }).first()).toBeVisible()
  await page.getByRole('group', { name: 'Print type' }).getByRole('button', { name: 'Filament' }).click()
  await expect(page.getByRole('combobox', { name: 'Material' })).toContainText('Typical filament · €25.00/kg')
  await page.getByLabel('Expected material').fill('100')
  await page.getByLabel('Total print hours').fill('5')
  await page.getByLabel('Hands-on time (minutes)').fill('0')
  await expect(roughQuote.getByText('€6.00', { exact: true }).first()).toBeVisible()
  await roughQuote.getByText('How it adds up').click()
  await expect(roughQuote.getByRole('term').filter({ hasText: '100 g filament' })).toBeVisible()
  await expect(roughQuote.getByRole('term').filter({ hasText: 'Failure allowance (10%)' })).toBeVisible()
  await screenshot(page, 'print-calculator')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(
    await page.evaluate(() => document.documentElement.clientHeight),
  )
  await screenshot(page, 'print-calculator-mobile')
  await page.setViewportSize({ width: 1280, height: 720 })
  // The shared rates live in Pricing settings and save as they change.
  await roughQuote.getByRole('link', { name: 'Pricing settings' }).click()
  await expect(page.getByRole('heading', { name: 'Pricing', level: 1 })).toBeVisible()
  await page.getByRole('group', { name: 'Electricity mode' }).getByRole('button', { name: 'preset' }).click()
  await page.getByLabel('Country electricity preset').fill('Cyprus')
  await page.getByRole('option', { name: 'Cyprus' }).click()
  await expect(page.getByText(/0\.2774 €\/kWh · Eurostat household average/)).toBeVisible()
  await page.getByLabel('Labour (€/h)').fill('20')
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'pricing-settings')
  await page.reload()
  await expect(page.getByLabel('Country electricity preset')).toHaveValue('🇨🇾 Cyprus · 0.2774 €/kWh')
  await expect(page.getByLabel('Labour (€/h)')).toHaveValue('20')
  // Another currency relabels every price and hides the euro electricity averages.
  await page.getByRole('combobox', { name: 'Currency' }).click()
  await page.getByRole('option', { name: 'GBP · British Pound' }).click()
  await expect(page.getByLabel('Labour (£/h)')).toBeVisible()
  await expect(page.getByLabel('Electricity (£/kWh)')).toHaveValue('0.2774')
  await expect(page.getByRole('group', { name: 'Electricity mode' })).toHaveCount(0)
  await screenshot(page, 'pricing-settings-currency')
  await page.getByRole('combobox', { name: 'Currency' }).click()
  await page.getByRole('option', { name: 'EUR · Euro' }).click()
  await expect(page.getByLabel('Labour (€/h)')).toBeVisible()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  // A filament added from the catalogue picker, with its price, replaces the typical filament in the quote.
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Consumables' }).click()
  await page.getByRole('button', { name: 'Add filament' }).click()
  const filamentPicker = page.getByRole('dialog', { name: 'Add filament' })
  await filamentPicker.getByRole('textbox', { name: 'Search by brand, name, or type' }).fill('Prusament PLA')
  await filamentPicker.getByRole('button', { name: 'Add Prusament PLA', exact: true }).click()
  const filamentDialog = page.getByRole('dialog', { name: 'Prusament PLA' })
  await expect(filamentDialog.getByText('Needs a colour and a price to save')).toBeVisible()
  await filamentDialog.getByRole('button', { name: 'Galaxy Silver' }).click()
  const pricedFilament = page.getByRole('dialog', { name: 'Prusament PLA · Galaxy Silver' })
  await pricedFilament.getByLabel('Price (€/kg)').fill('30')
  // A material's own slicer applies on the printer it was last recorded on, which only usage tracking knows.
  await expect(pricedFilament.getByRole('combobox', { name: 'Slicer' })).toHaveCount(0)
  await screenshot(page, 'filament-dialog')
  await pricedFilament.getByRole('button', { name: 'Add colour' }).click()
  await expect(page.getByRole('button', { name: 'Edit Prusament PLA · Galaxy Silver' })).toContainText('€30.00/kg')
  // Catalogue resins show their manufacturer's product photo, served from the app's own files.
  await page.getByRole('button', { name: 'Add resin' }).click()
  const resinPicker = page.getByRole('dialog', { name: 'Add resin' })
  await resinPicker.getByRole('textbox', { name: 'Search by brand, name, or type' }).fill('Formlabs Grey V5')
  const resinPhoto = resinPicker.getByRole('button', { name: 'Add Formlabs Grey V5', exact: true }).locator('img')
  await expect.poll(() => resinPhoto.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBeGreaterThan(0)
  await screenshot(page, 'resin-picker')
  await resinPicker.getByRole('button', { name: 'Close' }).click()
  // A supply comes from the catalogue too, priced by the litre as it is used.
  await page.getByRole('button', { name: 'Add supply' }).click()
  const supplyPicker = page.getByRole('dialog', { name: 'Add supply' })
  // A branded supply shows its maker's product photo, as catalogue resins and wear parts do.
  await supplyPicker.getByRole('textbox', { name: 'Search by brand, name, or type' }).fill('Glue Stick')
  const supplyPhoto = supplyPicker.getByRole('button', { name: 'Add Glue Stick', exact: true }).locator('img')
  await expect.poll(() => supplyPhoto.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBeGreaterThan(0)
  await supplyPicker.getByRole('textbox', { name: 'Search by brand, name, or type' }).fill('IPA')
  await screenshot(page, 'supply-picker')
  await supplyPicker.getByRole('button', { name: 'Add Isopropyl alcohol (IPA)' }).click()
  const supplyDialog = page.getByRole('dialog', { name: 'Isopropyl alcohol (IPA)' })
  await supplyDialog.getByLabel('Price (€/L)').fill('5')
  await supplyDialog.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Isopropyl alcohol (IPA)' })).toContainText('€5.00/L')
  await page.getByRole('link', { name: 'Calculator' }).click()
  await page.getByRole('group', { name: 'Print type' }).getByRole('button', { name: 'Filament' }).click()
  await expect(page.getByRole('combobox', { name: 'Material' })).toContainText('Prusament PLA · Galaxy Silver')
  await page.getByLabel('Expected material').fill('100')
  await roughQuote.getByText('How it adds up').click()
  await expect(roughQuote.getByRole('term').filter({ hasText: '100 g filament' })).toHaveText('100 g filament')
  await expect(roughQuote.getByRole('region', { name: 'Cost basis' })).toContainText('Prusament PLA · Galaxy Silver€30.00/kg€0.03/g')
  await page.goto('/calculator?printType=resin&material=12.5&unit=ml&hours=2.5&plates=2')
  await expect(page.getByRole('group', { name: 'Print type' }).getByRole('button', { name: 'Resin' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByLabel('Expected material')).toHaveValue('12.5')
  await expect(page.getByLabel('Total print hours')).toHaveValue('2.5')
  await expect(page.getByLabel('Plate runs')).toHaveValue('2')
  await expect(roughQuote).toContainText('Labour €20/h · failure allowance 10% · markup 50%')
  await expect(roughQuote).not.toContainText('defaults')
  await screenshot(page, 'print-calculator-prefilled')
  await page.getByRole('link', { name: 'Board', exact: true }).click()
  const questButton = page.getByRole('button', { name: 'STL Quest, 1 of 6 resolved, 10 XP' })
  await expect(questButton).toBeVisible()
  await questButton.click()
  await expect(page.getByRole('heading', { name: 'Learn by doing' })).toBeVisible()
  await expect(page.getByText('1 of 6 quests resolved · 10 of 100 XP earned')).toBeVisible()
  await screenshot(page, 'product-quest-list')
  await page.getByRole('button', { name: 'Skip Add your first print' }).click()
  await page.getByRole('button', { name: 'Show 2 resolved' }).click()
  await expect(page.getByRole('button', { name: 'Restore Add your first print' })).toBeVisible()
  await page.getByRole('button', { name: 'Restore Add your first print' }).click()
  await expect(page.getByText('1 of 6 quests resolved · 10 of 100 XP earned')).toBeVisible()
  await page.getByRole('button', { name: 'Add your first print 20 XP' }).click()
  const tour = page.getByRole('note', { name: 'STL Quest' })
  await expect(tour.getByRole('heading', { name: 'Add your first print' })).toBeVisible()
  await expect(tour.getByText('+20 XP')).toBeVisible()
  await expect(tour.getByText('Upload a model or save a link to put work in the queue.')).toBeVisible()
  await screenshot(page, 'product-tour-board')
  await tour.getByRole('button', { name: 'Close onboarding prompt' }).click()
  await expect(tour).toHaveCount(0)
  await expect(page.locator('.react-joyride__loader')).toHaveCount(0)
  // A lane's scrollbar must not take width when it appears, or a shelf rewraps its cards, changes height, and flickers.
  await expect(page.locator('.column-body')).not.toHaveCount(0)
  for (const lane of await page.locator('.column-body').all()) await expect(lane).toHaveCSS('scrollbar-gutter', 'stable')
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const uploadDialog = page.getByRole('dialog', { name: 'Add a print' })
  await expect(uploadDialog).toBeVisible()
  await expect(uploadDialog.getByRole('button', { name: 'Upload files' })).toBeVisible()
  await expect(uploadDialog.getByRole('button', { name: 'Add from link' })).toBeVisible()
  await uploadDialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Filters' }).click()
  await expect(page.getByText('More filters', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close filters' }).click()
  const boardViewers = page.getByLabel('1 person viewing this board')
  await expect(boardViewers).toBeVisible()
  await boardViewers.locator('[data-slot="avatar"]').hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText('Owner')
  await screenshot(page, 'board-presence')
  // An optional quest leads to the workspace switch it asks for, and tracking stays off until someone turns it on.
  await page.getByRole('button', { name: /STL Quest/ }).click()
  await page.getByRole('button', { name: 'Track usage and stock 10 XP' }).click()
  await expect(page).toHaveURL('/settings/board')
  await expect(tour.getByRole('heading', { name: 'Track usage and stock' })).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Track usage and stock' })).not.toBeChecked()
  await screenshot(page, 'product-tour-tracking')
  await tour.getByRole('button', { name: 'Close onboarding prompt' }).click()
  await page.goto('/settings/storage?cloud=onedrive&outcome=connected')
  await expect(page.getByRole('heading', { name: 'Storage', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Switch to OneDrive' })).toBeVisible()
  await expect(page.getByText('OneDrive is connected')).toBeVisible()
  await expect(page.getByText('Save storage to create this workspace’s folder.')).toBeVisible()
  await expect(page).toHaveURL('/settings/storage')
  await screenshot(page, 'cloud-storage-oauth-return')
  await page.getByRole('button', { name: 'All storage options' }).click()
  await page.getByRole('button', { name: /Remote folder over WebDAV/ }).click()
  await expect(page.getByText('A normal folder on hardware you control')).toBeVisible()
  await expect(page.getByLabel('WebDAV endpoint')).toHaveAttribute('placeholder', 'https://storage.example.com/dav')
  await expect(page.getByLabel('Folder')).toHaveValue('stlquest')
  await expect(page.getByRole('link', { name: 'Set up remote WebDAV' })).toHaveAttribute(
    'href',
    'https://github.com/richardsolomou/stl.quest/blob/main/docs/webdav.md',
  )
  await screenshot(page, 'remote-folder-storage')
  await page.getByRole('button', { name: 'All storage options' }).click()
  await page.getByRole('button', { name: 'Edit current storage' }).click()
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('Connection verified')).toBeVisible()
  await screenshot(page, 'storage-connection-verified')
  await page.getByRole('button', { name: 'Save storage' }).click()
  await expect(page.getByRole('button', { name: 'No storage changes' })).toBeVisible()
  await page.getByRole('link', { name: 'Printers' }).click()
  await expect(page.getByRole('heading', { name: 'Printers' })).toBeVisible()
  await page.getByRole('button', { name: 'Add printer' }).click()
  await screenshot(page, 'printer-preset-picker')
  await page.getByLabel('Search printers').fill('Uniformation GK3 Ultra')
  const uniformationResult = page.getByRole('button', { name: 'Add Uniformation GK3 Ultra', exact: true })
  await expect(uniformationResult).toBeVisible()
  await expect.poll(() => uniformationResult.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await page.setViewportSize({ width: 320, height: 800 })
  // Results sit under their brand, so a card names only the model.
  await expect(page.getByRole('heading', { name: 'Uniformation · 1' })).toBeVisible()
  await expect.poll(async () => (await uniformationResult.boundingBox())?.width ?? 0).toBeGreaterThan(200)
  await expect
    .poll(() => uniformationResult.getByText('GK3 Ultra', { exact: true }).evaluate((label) => label.scrollWidth <= label.clientWidth + 1))
    .toBe(true)
  await screenshot(page, 'printer-uniformation-search-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByLabel('Search printers').fill('HeyGears Reflex 2')
  const heyGearsResult = page.getByRole('button', { name: 'Add HeyGears Reflex 2', exact: true })
  await expect(heyGearsResult).toBeVisible()
  await expect.poll(() => heyGearsResult.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await screenshot(page, 'printer-heygears-search-desktop')
  await page.getByLabel('Search printers').fill('resin')
  await expect.poll(() => page.getByRole('button', { name: /^Add / }).count()).toBeLessThan(50)
  await page.getByLabel('Search printers').fill('Elegoo Mars 2')
  await page.getByRole('button', { name: 'Add Elegoo Mars 2', exact: true }).click()
  const presetPrinter = page.getByRole('button', { name: 'Edit Elegoo Mars 2' })
  await expect.poll(() => presetPrinter.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await screenshot(page, 'selected-printer-image')
  await expect(page.locator('[data-slot="settings-page"]')).toHaveAttribute('data-saving', 'false')
  await presetPrinter.click()
  const presetPrinterDialog = page.getByRole('dialog', { name: 'Elegoo Mars 2' })
  // A catalogue printer reads its model's facts as text and follows the model's name until it is renamed.
  await expect(presetPrinterDialog.getByRole('region', { name: 'Model' })).toContainText('Resin · 82.62 × 130.56 × 150 mm')
  await expect(presetPrinterDialog.getByLabel('Width', { exact: true })).toHaveCount(0)
  await expect(presetPrinterDialog.getByLabel('Name', { exact: true })).toHaveAttribute('placeholder', 'Elegoo Mars 2')
  await presetPrinterDialog.getByLabel('Name', { exact: true }).fill(printerName)
  await screenshot(page, 'catalogue-printer-dialog')
  const renamedPrinterDialog = page.getByRole('dialog', { name: printerName })
  await renamedPrinterDialog.getByRole('button', { name: 'Done' }).click()
  await expect(renamedPrinterDialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: `Edit ${printerName}` })).toBeVisible()
  await page.goto('/')

  await expect(page.getByRole('link', { name: 'Planner' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sort requests: Requester priorities' })).toHaveText('Sort')

  let releaseThumbnail!: () => void
  const delayedThumbnail = new Promise<void>((resolve) => {
    releaseThumbnail = resolve
  })
  let thumbnailDelayed = false
  await page.route('**/api/thumbs/**', async (route) => {
    if (thumbnailDelayed) return await route.continue()
    thumbnailDelayed = true
    await delayedThumbnail
    // A brief storage failure answers 503; the card has to ask again instead of settling on the placeholder.
    await route.fulfill({ status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '1' }, body: 'temporarily unavailable' })
  })
  await upload(page, { name: 'first-model', printType: 'Resin', buffer: boxStl('first-model', 10, 10, 10) })
  const firstThumbnail = requestCard(page, 'first-model')
  const firstRequestId = await firstThumbnail.getAttribute('data-request-id')
  expect(firstRequestId).not.toBeNull()
  await expect(firstThumbnail.getByLabel('Loading thumbnail')).toBeVisible({ timeout: 30_000 })
  await screenshot(page, 'thumbnail-loading')
  releaseThumbnail()
  await expect(firstThumbnail.getByLabel('Loading thumbnail')).toHaveCount(0)
  await expect
    .poll(() => firstThumbnail.locator('img[src*="/api/thumbs/"]').evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
  await page.unroute('**/api/thumbs/**')
  await upload(page, { name: 'large-order', printType: 'Resin', buffer: boxStl('large-order', 20, 10, 10), quantity: 3 })
  await upload(page, { name: 'bulk-move-a', printType: 'Resin', buffer: boxStl('bulk-move-a', 10, 10, 10), quantity: 2 })
  await upload(page, { name: 'bulk-move-b', printType: 'Resin', buffer: boxStl('bulk-move-b', 10, 10, 10), quantity: 3 })
  await upload(page, { name: 'bulk-move-single-a', printType: 'Resin', buffer: boxStl('bulk-move-single-a', 10, 10, 10) })
  await upload(page, { name: 'bulk-move-single-b', printType: 'Resin', buffer: boxStl('bulk-move-single-b', 10, 10, 10) })
  await upload(page, { name: 'bulk-move-single-c', printType: 'Resin', buffer: boxStl('bulk-move-single-c', 10, 10, 10) })

  await requestCard(page, 'large-order').click({ button: 'right' })
  await screenshot(page, 'download-copies-menu')
  const copiesDownloadPromise = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download 3 copies' }).click()
  await expect(page.getByText('Zipping 3 files', { exact: true })).toBeVisible()
  const copiesArchive = await fs.readFile(await (await copiesDownloadPromise).path())
  for (const name of ['large-order.stl', 'large-order (2).stl', 'large-order (3).stl']) {
    expect(copiesArchive.includes(Buffer.from(name))).toBe(true)
  }
  await requestCard(page, 'bulk-move-single-c').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /copies/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await requestCard(page, 'bulk-move-a').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'bulk-move-b').click({ modifiers: ['Shift'] })
  await expect(page.getByText('2 selected', { exact: true })).toBeHidden()
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
  await requestCard(page, 'bulk-move-a').click({ button: 'right' })
  await screenshot(page, 'download-selection-copies-menu')
  const selectionCopiesDownloadPromise = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download all copies' }).click()
  await expect(page.getByText('Zipping 5 files', { exact: true })).toBeVisible()
  const selectionCopiesArchive = await fs.readFile(await (await selectionCopiesDownloadPromise).path())
  for (const name of ['bulk-move-a.stl', 'bulk-move-a (2).stl', 'bulk-move-b.stl', 'bulk-move-b (2).stl', 'bulk-move-b (3).stl']) {
    expect(selectionCopiesArchive.includes(Buffer.from(name))).toBe(true)
  }
  expect(selectionCopiesArchive.includes(Buffer.from('bulk-move-a (3).stl'))).toBe(false)
  await page.keyboard.press('Escape')
  await expect(page.getByText('2 selected', { exact: true })).toHaveCount(0)

  await requestCard(page, 'bulk-move-single-a').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'bulk-move-single-b').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'bulk-move-single-a').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /copies/ })).toHaveCount(0)
  const batchDownloadPromise = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download models' }).click()
  await expect(page.getByText('Zipping 2 models', { exact: true })).toBeVisible()
  await screenshot(page, 'batch-download-preparing')
  const batchDownload = await batchDownloadPromise
  expect(batchDownload.suggestedFilename()).toBe('stlquest-models.zip')
  const batchArchive = await fs.readFile(await batchDownload.path())
  expect(batchArchive.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  expect(batchArchive.includes(Buffer.from('bulk-move-single-a.stl'))).toBe(true)
  expect(batchArchive.includes(Buffer.from('bulk-move-single-b.stl'))).toBe(true)
  await requestCard(page, 'bulk-move-single-a').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  const singleBatchMove = page.getByRole('dialog', { name: 'Move 2 selected requests' })
  await screenshot(page, 'bulk-move-single-destination')
  await choose(singleBatchMove.getByLabel('Destination'), 'Up next')
  await singleBatchMove.getByRole('button', { name: 'Move all' }).click()
  await expect(singleBatchMove).toHaveCount(0)
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-move-single-a' })).toBeVisible()
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-move-single-b' })).toBeVisible()
  await selectRequestCards(page, ['first-model', 'bulk-move-single-a'], multipleSelectionModifier)
  await requestCard(page, 'first-model').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Add to group' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'Download models' })).toBeVisible()
  await screenshot(page, 'cross-column-selection')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(0)
  await requestCard(page, 'bulk-move-single-a').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'bulk-move-single-b').click({ modifiers: [multipleSelectionModifier] })
  let releaseBulkMove!: () => void
  let finishBulkMove!: () => void
  const delayedBulkMove = new Promise<void>((resolve) => {
    releaseBulkMove = resolve
  })
  const bulkMoveFinished = new Promise<void>((resolve) => {
    finishBulkMove = resolve
  })
  await page.route('**/*', async (route) => {
    if (route.request().method() !== 'POST' || !new URL(route.request().url()).pathname.startsWith('/_serverFn/')) {
      return await route.continue()
    }
    await delayedBulkMove
    await route.continue()
    finishBulkMove()
  })
  await dragCard(page, 'bulk-move-single-a', 'up_next', 'todo')
  await expect(page.getByRole('dialog', { name: 'Move 2 selected requests' })).toHaveCount(0)
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-move-single-a' })).toBeVisible()
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-move-single-b' })).toBeVisible()
  const bulkMoveResponse = page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname.startsWith('/_serverFn/'),
  )
  releaseBulkMove()
  await bulkMoveFinished
  await bulkMoveResponse
  await page.unroute('**/*')
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(0)

  await selectRequestCards(page, ['bulk-move-a', 'bulk-move-b', 'bulk-move-single-c'], multipleSelectionModifier)
  await dragCard(page, 'bulk-move-a', 'todo', 'up_next', true)
  const batchMove = page.getByRole('dialog', { name: 'Move 3 selected requests' })
  await expect(batchMove.getByLabel('Instances of bulk-move-a to move')).toHaveValue('2')
  await expect(batchMove.getByText('bulk-move-single-c')).toHaveCount(0)
  await batchMove.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('3 selected', { exact: true })).toBeHidden()
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(3)
  await requestCard(page, 'bulk-move-a').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  await choose(batchMove.getByLabel('Destination'), 'Up next')
  await batchMove.getByLabel('Instances of bulk-move-a to move').fill('1')
  await screenshot(page, 'bulk-move-desktop')
  await batchMove.getByRole('button', { name: 'Move all' }).click()
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-move-a' })).toHaveCount(0)
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-move-a' })).toContainText('×2')
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-move-b' })).toContainText('×3')
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-move-single-c' })).toContainText('×1')

  await requestCard(page, 'bulk-move-single-c').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Download model', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Move', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  const cardMove = page.getByRole('dialog', { name: 'Move copies' })
  await choose(cardMove.getByLabel('Destination'), 'Printing')
  await cardMove.getByRole('button', { name: 'Move', exact: true }).click()
  await requestCard(page, 'bulk-move-single-c').click({ button: 'right' })
  await screenshot(page, 'card-context-menu')
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  await choose(cardMove.getByLabel('Destination'), 'Queue')
  await cardMove.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(cardMove).toBeHidden()
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-move-single-c' })).toBeVisible()

  await upload(page, {
    name: 'print-again',
    printType: 'Resin',
    format: 'obj',
    buffer: Buffer.from('o print-again\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3\n'),
  })
  await upload(page, { name: 'selected-repeat', printType: 'Resin', buffer: boxStl('selected-repeat', 10, 10, 10) })
  await dragCard(page, 'print-again', 'todo', 'in_progress')
  await requestCard(page, 'print-again').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'selected-repeat').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'print-again').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Print again…' }).click()
  const repeatRequest = page.getByRole('dialog', { name: 'Print again' })
  await expect(repeatRequest.getByText('Create new requests for 2 selected prints.')).toBeVisible()
  await repeatRequest.getByLabel('Copies').fill('4')
  await screenshot(page, 'print-again-dialog')
  await repeatRequest.getByRole('button', { name: 'Create requests' }).click()
  const repeatedPrint = page.locator('[data-status="todo"] button.card[data-request-name="print-again"]')
  const repeatedSelectedPrint = page
    .locator('[data-status="todo"] button.card[data-request-name="selected-repeat"]')
    .filter({ hasText: '×4' })
  const originalPrint = page.locator('[data-status="in_progress"] button.card[data-request-name="print-again"]')
  await expect(repeatedPrint).toContainText('×4')
  await expect(repeatedSelectedPrint).toContainText('×4')
  await expect(originalPrint).toContainText('×1')
  await expect.poll(() => repeatedPrint.locator('.thumb img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await repeatedSelectedPrint.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page
    .getByRole('alertdialog', { name: 'Delete 4 copies of “selected-repeat”?' })
    .getByRole('button', { name: 'Delete copies' })
    .click()
  const originalSelectedPrint = page
    .locator('[data-status="todo"] button.card[data-request-name="selected-repeat"]')
    .filter({ hasText: '×1' })
  await originalSelectedPrint.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 1 copy of “selected-repeat”?' }).getByRole('button', { name: 'Delete copy' }).click()
  await repeatedPrint.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 4 copies of “print-again”?' }).getByRole('button', { name: 'Delete copies' }).click()
  await expect(repeatedPrint).toHaveCount(0)
  await originalPrint.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 1 copy of “print-again”?' }).getByRole('button', { name: 'Delete copy' }).click()
  await expect(originalPrint).toHaveCount(0)

  await upload(page, { name: 'split-delete', printType: 'Resin', buffer: boxStl('split-delete', 10, 10, 10), quantity: 2 })
  await upload(page, { name: 'stack-move', printType: 'Resin', buffer: boxStl('stack-move', 10, 10, 10), quantity: 2 })
  await upload(page, { name: 'tagged-cohorts', printType: 'Resin', buffer: boxStl('tagged-cohorts', 10, 10, 10), quantity: 2 })
  await dragCard(page, 'stack-move', 'todo', 'in_progress')
  await expect(page.getByRole('dialog', { name: 'Move copies' })).toHaveCount(0)
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'stack-move' })).toHaveCount(0)
  await expect(page.locator('[data-status="in_progress"] button.card').filter({ hasText: 'stack-move' })).toContainText('×2')
  await screenshot(page, 'stack-move-all-copies')
  await dragCard(page, 'split-delete', 'todo', 'in_progress', true)
  const splitMove = page.getByRole('dialog', { name: 'Move copies' })
  await screenshot(page, 'stack-move-split-copies')
  await splitMove.getByLabel('Copies (of 2)').fill('1')
  await splitMove.getByRole('button', { name: 'Move', exact: true }).click()
  await page.locator('[data-status="in_progress"] button.card').filter({ hasText: 'split-delete' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const splitDelete = page.getByRole('alertdialog', { name: 'Delete 1 copy of “split-delete”?' })
  await splitDelete.getByRole('button', { name: 'Delete copy' }).click()
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'split-delete' })).toContainText('×1')
  await expect(page.locator('[data-status="in_progress"] button.card').filter({ hasText: 'split-delete' })).toHaveCount(0, {
    timeout: 10_000,
  })

  await dragCard(page, 'tagged-cohorts', 'todo', 'in_progress', true)
  const cohortSplit = page.getByRole('dialog', { name: 'Move copies' })
  await cohortSplit.getByLabel('Copies (of 2)').fill('1')
  await cohortSplit.getByRole('button', { name: 'Move', exact: true }).click()
  for (const [status, tag] of [
    ['todo', 'Build plate one'],
    ['in_progress', 'Build plate two'],
  ] as const) {
    const taggedCard = page.locator(`[data-status="${status}"] button.card`).filter({ hasText: 'tagged-cohorts' })
    await taggedCard.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Manage tags' }).click()
    const dialog = page.getByRole('dialog', { name: 'Tag prints' })
    await dialog.getByLabel('Find or create tags').fill(tag)
    await dialog.getByLabel('Find or create tags').press('Enter')
    await expect(requestCardTag(taggedCard, tag)).toHaveCount(1)
    await dialog.getByRole('button', { name: 'Done' }).click()
  }
  await dragCard(page, 'tagged-cohorts', 'in_progress', 'in_progress')
  await expect(
    requestCardTag(page.locator('[data-status="in_progress"] button.card').filter({ hasText: 'tagged-cohorts' }), 'Build plate two'),
  ).toHaveCount(1)
  await dragCard(page, 'tagged-cohorts', 'in_progress', 'todo')
  const taggedCopies = page.locator('[data-status="todo"] button.card').filter({ hasText: 'tagged-cohorts' })
  await expect(taggedCopies).toHaveCount(2)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  await expect(requestCardTag(taggedCopies, 'Build plate two')).toHaveCount(1)
  await screenshot(page, 'tagged-cohorts-stay-separate')
  // Adding a tag to a selection that includes copies already carrying it tags only the other selected copies.
  await taggedCopies.filter({ has: page.locator('[data-tag-dot^="Build plate one"]') }).click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'split-delete').click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'split-delete').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Manage tags' }).click()
  const selectionTags = page.getByRole('dialog', { name: 'Tag prints' })
  await selectionTags.getByLabel('Find or create tags').fill('Build plate one')
  await page.getByRole('option', { name: 'Build plate one, on some copies', exact: true }).click()
  await expect(requestCardTag(requestCard(page, 'split-delete'), 'Build plate one')).toHaveCount(1)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  await selectionTags.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: /Filters/ }).click()
  await page.getByLabel('Filter by tag').click()
  await page.getByRole('option', { name: 'Build plate one', exact: true }).click()
  await expect(taggedCopies).toHaveCount(1)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  await page.getByRole('button', { name: 'Close filters' }).click()
  await page.getByRole('button', { name: 'Build plate one', exact: true }).click()
  await taggedCopies.filter({ has: page.locator('[data-tag-dot^="Build plate two"]') }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Manage tags' }).click()
  const untagCopy = page.getByRole('dialog', { name: 'Tag prints' })
  await untagCopy.getByLabel('Find or create tags').fill('Build plate two')
  await page.getByRole('option', { name: 'Build plate two', exact: true }).click()
  await untagCopy.getByRole('button', { name: 'Done' }).click()
  // An untagged card stands for that print's untagged copies only, not the tagged copies on its other cards.
  const untaggedCopy = taggedCopies.filter({ hasNot: page.locator('[data-tag-dot]') })
  await untaggedCopy.click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'split-delete').click({ modifiers: [multipleSelectionModifier] })
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
  await requestCard(page, 'split-delete').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const partlyTaggedDelete = page.getByRole('alertdialog', { name: 'Delete 2 selected cards?' })
  await expect(partlyTaggedDelete).toContainText('This removes 2 instances')
  await partlyTaggedDelete.getByRole('button', { name: 'Cancel' }).click()
  // The picker reflects only the selected copies, and removing a tag leaves it on the copies left out of the selection.
  await requestCard(page, 'split-delete').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Manage tags' }).click()
  const partlyTaggedTags = page.getByRole('dialog', { name: 'Tag prints' })
  await partlyTaggedTags.getByLabel('Find or create tags').fill('Build plate one')
  await screenshot(page, 'tag-picker-partial-tag')
  await page.getByRole('option', { name: 'Build plate one, on some copies', exact: true }).click()
  await expect(taggedCopies).toHaveCount(1)
  await partlyTaggedTags.getByLabel('Find or create tags').fill('Build plate one')
  await page.getByRole('option', { name: 'Build plate one', exact: true }).click()
  await expect(requestCardTag(requestCard(page, 'split-delete'), 'Build plate one')).toHaveCount(0)
  await partlyTaggedTags.getByRole('button', { name: 'Done' }).click()
  await expect(taggedCopies).toHaveCount(2)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  // Moving a selected untagged card leaves the print's tagged copies, and their tags, where they were.
  await untaggedCopy.click({ modifiers: [multipleSelectionModifier] })
  await requestCard(page, 'split-delete').click({ modifiers: [multipleSelectionModifier] })
  await dragOnto(untaggedCopy, page.locator('[data-status="up_next"] .column-body'))
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(0)
  await page.reload()
  const movedUntaggedCopy = page.locator('[data-status="up_next"] button.card').filter({ hasText: 'tagged-cohorts' })
  await expect(movedUntaggedCopy).toHaveCount(1)
  await expect(requestCardTag(movedUntaggedCopy, 'Build plate one')).toHaveCount(0)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  await movedUntaggedCopy.click({ modifiers: [multipleSelectionModifier] })
  await page
    .locator('[data-status="up_next"] button.card')
    .filter({ hasText: 'split-delete' })
    .click({ modifiers: [multipleSelectionModifier] })
  await dragOnto(movedUntaggedCopy, page.locator('[data-status="todo"] .column-body'))
  await expect(taggedCopies).toHaveCount(2)
  await expect(requestCard(page, 'split-delete')).toBeVisible()
  // Deleting an untagged card, on its own or in a selection, leaves the print's tagged copies and their tags.
  await untaggedCopy.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 1 copy of “tagged-cohorts”?' }).getByRole('button', { name: 'Delete copy' }).click()
  await page.reload()
  await expect(taggedCopies).toHaveCount(1)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  await taggedCopies.click()
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Copies', { exact: true }).fill('2')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.keyboard.press('Escape')
  await expect(taggedCopies).toHaveCount(2)
  await untaggedCopy.click({ modifiers: [multipleSelectionModifier] })
  await untaggedCopy.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 1 selected card?' }).getByRole('button', { name: 'Delete copy' }).click()
  await page.reload()
  await expect(taggedCopies).toHaveCount(1)
  await expect(requestCardTag(taggedCopies, 'Build plate one')).toHaveCount(1)
  // Deleting a multi-tag card removes only the tags its own copies carry, and a selection can delete two cards of one print.
  await upload(page, { name: 'multi-tag-delete', printType: 'Resin', buffer: boxStl('multi-tag-delete', 10, 10, 10) })
  const multiTagCards = page.locator('[data-status="todo"] button.card').filter({ hasText: 'multi-tag-delete' })
  const multiTagCard = (tag: string) => multiTagCards.filter({ has: page.locator(`[data-tag-dot^="${tag}"]`) })
  const untaggedMultiTagCard = multiTagCards.filter({ hasNot: page.locator('[data-tag-dot]') })
  const addMultiTagCopy = async () => {
    await multiTagCards.first().click()
    await page.getByRole('button', { name: 'Edit' }).click()
    await page.getByLabel('Copies', { exact: true }).fill('2')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await page.keyboard.press('Escape')
    await expect(multiTagCards).toHaveCount(2)
  }
  const tagMultiTagCard = async (card: Locator, tags: { create?: string; existing?: string[] }) => {
    await card.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Manage tags' }).click()
    const dialog = page.getByRole('dialog', { name: 'Tag prints' })
    if (tags.create) {
      await dialog.getByLabel('Find or create tags').fill(tags.create)
      await dialog.getByLabel('Find or create tags').press('Enter')
    }
    for (const tag of tags.existing ?? []) {
      await dialog.getByLabel('Find or create tags').fill(tag)
      await page.getByRole('option', { name: new RegExp(`^${tag}`) }).click()
    }
    await dialog.getByRole('button', { name: 'Done' }).click()
  }
  await tagMultiTagCard(multiTagCards, { create: 'Plate A' })
  await addMultiTagCopy()
  await tagMultiTagCard(untaggedMultiTagCard, { create: 'Plate B' })
  await multiTagCard('Plate A').click({ modifiers: [multipleSelectionModifier] })
  await multiTagCard('Plate B').click({ modifiers: [multipleSelectionModifier] })
  await tagMultiTagCard(multiTagCard('Plate B'), { create: 'Plate C' })
  await page.keyboard.press('Escape')
  await expect(multiTagCard('Plate C')).toHaveCount(2)
  await multiTagCard('Plate A').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 1 copy of “multi-tag-delete”?' }).getByRole('button', { name: 'Delete copy' }).click()
  await page.reload()
  await expect(multiTagCards).toHaveCount(1)
  await expect(requestCardTag(multiTagCards, 'Plate B')).toHaveCount(1)
  await expect(requestCardTag(multiTagCards, 'Plate C')).toHaveCount(1)
  await addMultiTagCopy()
  await multiTagCard('Plate B').click({ modifiers: [multipleSelectionModifier] })
  await multiTagCard('Plate C').click({ modifiers: [multipleSelectionModifier] })
  await tagMultiTagCard(multiTagCard('Plate B'), { existing: ['Plate A'] })
  await page.keyboard.press('Escape')
  await expect(multiTagCard('Plate A')).toHaveCount(2)
  // Moving a multi-tag card, on its own, from its menu, in a selection, or with a whole tag, takes only the tags its copies carry.
  const upNextMultiTagCards = page.locator('[data-status="up_next"] button.card').filter({ hasText: 'multi-tag-delete' })
  const upNextMultiTagCard = (tag: string) => upNextMultiTagCards.filter({ has: page.locator(`[data-tag-dot^="${tag}"]`) })
  const upNextColumn = page.locator('[data-status="up_next"] .column-body')
  await dragOnto(multiTagCard('Plate B'), upNextColumn)
  await page.reload()
  await expect(upNextMultiTagCards).toHaveCount(1)
  await expect(requestCardTag(upNextMultiTagCards, 'Plate A')).toHaveCount(1)
  await expect(requestCardTag(upNextMultiTagCards, 'Plate C')).toHaveCount(0)
  await expect(multiTagCards).toHaveCount(1)
  await expect(requestCardTag(multiTagCards, 'Plate A')).toHaveCount(1)
  await expect(requestCardTag(multiTagCards, 'Plate B')).toHaveCount(0)
  await upNextMultiTagCards.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  const multiTagMove = page.getByRole('dialog', { name: 'Move copies' })
  await choose(multiTagMove.getByLabel('Destination'), 'Queue')
  await multiTagMove.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(multiTagMove).toBeHidden()
  await page.reload()
  await expect(multiTagCard('Plate A')).toHaveCount(2)
  await expect(requestCardTag(multiTagCard('Plate B'), 'Plate C')).toHaveCount(0)
  // A Ctrl/Cmd-click deselects a card its tag selected and keeps the rest of the tag selected.
  await requestCardTag(multiTagCard('Plate B'), 'Plate A').click()
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
  await multiTagCard('Plate B').click({ modifiers: [multipleSelectionModifier] })
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(1)
  await expect(multiTagCard('Plate C')).toHaveAttribute('aria-pressed', 'true')
  await multiTagCard('Plate B').click({ modifiers: [multipleSelectionModifier] })
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
  await dragOnto(multiTagCard('Plate B'), upNextColumn)
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(0)
  await page.reload()
  await expect(upNextMultiTagCard('Plate A')).toHaveCount(2)
  await expect(requestCardTag(upNextMultiTagCard('Plate B'), 'Plate C')).toHaveCount(0)
  await dragTag(page, 'multi-tag-delete', 'Plate B', 'up_next', 'todo')
  await page.reload()
  await expect(requestCardTag(multiTagCards, 'Plate A')).toHaveCount(1)
  await expect(requestCardTag(multiTagCards, 'Plate C')).toHaveCount(0)
  await expect(requestCardTag(upNextMultiTagCards, 'Plate A')).toHaveCount(1)
  await expect(requestCardTag(upNextMultiTagCards, 'Plate B')).toHaveCount(0)
  await dragTag(page, 'multi-tag-delete', 'Plate C', 'up_next', 'todo')
  await expect(multiTagCard('Plate A')).toHaveCount(2)
  await expect(upNextMultiTagCards).toHaveCount(0)
  await multiTagCard('Plate B').click({ modifiers: [multipleSelectionModifier] })
  await multiTagCard('Plate C').click({ modifiers: [multipleSelectionModifier] })
  await multiTagCard('Plate B').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 2 selected cards?' }).getByRole('button', { name: 'Delete copies' }).click()
  await expect(multiTagCards).toHaveCount(0)
  await page.reload()
  await expect(multiTagCards).toHaveCount(0)

  await upload(page, { name: 'context-delete', printType: 'Resin', buffer: boxStl('context-delete', 10, 10, 10) })
  await requestCard(page, 'context-delete').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const contextDelete = page.getByRole('alertdialog', { name: 'Delete 1 copy of “context-delete”?' })
  let finishContextDelete!: () => void
  const contextDeleteFinished = new Promise<void>((resolve) => {
    finishContextDelete = resolve
  })
  let contextDeleteResumed!: () => void
  const contextDeleteResuming = new Promise<void>((resolve) => {
    contextDeleteResumed = resolve
  })
  await page.route('**/*', async (route) => {
    const isPost = route.request().method() === 'POST'
    if (isPost) await contextDeleteFinished
    await route.continue()
    if (isPost) contextDeleteResumed()
  })
  await contextDelete.getByRole('button', { name: 'Delete copy' }).click()
  await expect(contextDelete).toHaveCount(0)
  await expect(requestCard(page, 'context-delete')).toHaveCount(0)
  await screenshot(page, 'optimistic-context-delete')
  finishContextDelete()
  await contextDeleteResuming
  await page.unroute('**/*')

  await upload(page, { name: 'optimistic-delete', printType: 'Resin', buffer: boxStl('optimistic-delete', 10, 10, 10) })
  await requestCard(page, 'optimistic-delete').click()
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  let finishDelete!: () => void
  const deleteFinished = new Promise<void>((resolve) => {
    finishDelete = resolve
  })
  let deleteResumed!: () => void
  const deleteResuming = new Promise<void>((resolve) => {
    deleteResumed = resolve
  })
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'POST') {
      await deleteFinished
      await route.continue()
      deleteResumed()
      return
    }
    await route.continue()
  })
  await page.getByRole('alertdialog', { name: 'Delete “optimistic-delete”?' }).getByRole('button', { name: 'Delete request' }).click()
  await expect(requestCard(page, 'optimistic-delete')).toHaveCount(0)
  await screenshot(page, 'optimistic-request-delete')
  finishDelete()
  await deleteResuming
  await page.unroute('**/*')

  await requestCard(page, 'bulk-move-single-a').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Manage tags' }).click()
  const addTags = page.getByRole('dialog', { name: 'Tag prints' })
  const tagAutocomplete = addTags.getByLabel('Find or create tags')
  // New tags are created flat; nesting happens later, by dragging one onto another in Manage tags.
  await tagAutocomplete.fill('Build plates')
  await tagAutocomplete.press('ArrowDown')
  await tagAutocomplete.press('Enter')
  await expect(requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Build plates')).toHaveCount(1)
  await expect(tagAutocomplete).toBeFocused()

  // Pressing Enter with nothing arrowed onto creates the typed tag directly, rather than discarding it.
  await tagAutocomplete.fill('Plate 14')
  await screenshot(page, 'print-tag-selector')
  await tagAutocomplete.press('Enter')
  await expect(requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Plate 14')).toHaveCount(1)
  await expect(tagAutocomplete).toBeFocused()

  const longTag = 'A very long production batch tag that should stay compact on the board'
  await tagAutocomplete.fill(longTag)
  await tagAutocomplete.press('Enter')
  await expect(requestCardTag(requestCard(page, 'bulk-move-single-a'), longTag)).toHaveCount(1)
  await expect(tagAutocomplete).toBeFocused()

  await tagAutocomplete.fill('Plate 14')
  await page.getByRole('option', { name: 'Plate 14' }).click()
  await expect(requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Plate 14')).toHaveCount(0)
  await tagAutocomplete.fill('Plate 14')
  await page.getByRole('option', { name: 'Plate 14' }).click()
  await expect(requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Plate 14')).toHaveCount(1)
  await addTags.getByRole('button', { name: 'Done' }).click()
  const longTagDot = requestCardTag(requestCard(page, 'bulk-move-single-a'), longTag)
  await longTagDot.hover()
  await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText(`Select all from ${longTag}`)
  const adjacentTagDot = requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Plate 14')
  const adjacentTagBox = await adjacentTagDot.boundingBox()
  expect(adjacentTagBox).not.toBeNull()
  await page.mouse.move(adjacentTagBox!.x + adjacentTagBox!.width / 2, adjacentTagBox!.y + adjacentTagBox!.height / 2)
  await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText('Select all from Plate 14')
  await screenshot(page, 'print-tag-hover')
  await requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Plate 14').click()
  await expect(requestCard(page, 'bulk-move-single-a')).toHaveAttribute('aria-pressed', 'true')
  await screenshot(page, 'tag-click-selection')
  await requestCard(page, 'bulk-move-single-a').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Move', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  let finishTagMove!: () => void
  const tagMoveFinished = new Promise<void>((resolve) => {
    finishTagMove = resolve
  })
  let tagMoveResumed!: () => void
  const tagMoveResuming = new Promise<void>((resolve) => {
    tagMoveResumed = resolve
  })
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'POST') {
      await tagMoveFinished
      await route.continue()
      tagMoveResumed()
      return
    }
    await route.continue()
  })
  await dragCard(page, 'bulk-move-single-a', 'todo', 'up_next')
  await expect(
    requestCardTag(page.locator('[data-status="up_next"] .card').filter({ hasText: 'bulk-move-single-a' }), 'Plate 14'),
  ).toHaveCount(1)
  await screenshot(page, 'optimistic-tag-move')
  finishTagMove()
  await tagMoveResuming
  await page.unroute('**/*')
  await dragTag(page, 'bulk-move-single-a', 'Plate 14', 'up_next', 'todo')
  await expect(
    requestCardTag(page.locator('[data-status="todo"] .card').filter({ hasText: 'bulk-move-single-a' }), 'Plate 14'),
  ).toHaveCount(1)
  await dragTag(page, 'bulk-move-single-a', 'Plate 14', 'todo', 'up_next')
  await expect(
    requestCardTag(page.locator('[data-status="up_next"] .card').filter({ hasText: 'bulk-move-single-a' }), 'Plate 14'),
  ).toHaveCount(1)

  await page.getByRole('button', { name: 'Tags', exact: true }).click()
  const manageTags = page.getByRole('dialog', { name: 'Manage tags' })
  await screenshot(page, 'manage-tags-list')
  await manageTags.getByRole('button', { name: 'New tag' }).click()
  await screenshot(page, 'manage-tags-create')
  await manageTags.getByLabel('Name').fill('Space Marines')
  await manageTags.getByRole('button', { name: 'Create tag' }).click()
  await expect(manageTags.getByRole('button', { name: 'Edit Space Marines' })).toBeVisible()
  await manageTags.getByRole('button', { name: 'New tag' }).click()
  await manageTags.getByLabel('Name').fill('space marines')
  await expect(manageTags.getByText('Another tag already uses this name.')).toBeVisible()
  await expect(manageTags.getByRole('button', { name: 'Create tag' })).toBeDisabled()
  // Tags are shown by full path, so the same name is free under another parent.
  await choose(manageTags.getByLabel('Parent'), 'Build plates')
  await expect(manageTags.getByText('Another tag already uses this name.')).toHaveCount(0)
  await expect(manageTags.getByRole('button', { name: 'Create tag' })).toBeEnabled()
  await manageTags.getByRole('button', { name: 'Back' }).click()

  // Dragging a tag onto another nests it there, instead of requiring a trip into its edit form.
  await dragOnto(
    manageTags.locator('[data-slot="item"]').filter({ hasText: 'Plate 14' }),
    manageTags.locator('[data-slot="item"]').filter({ hasText: 'Build plates' }),
  )
  await expect(manageTags.getByRole('button', { name: 'Edit Build plates / Plate 14' })).toBeVisible()
  await screenshot(page, 'hierarchical-tags')
  await manageTags.getByRole('button', { name: 'Done' }).click()

  await page.getByRole('button', { name: 'Filters' }).click()
  const tagFilter = page.getByLabel('Filter by tag')
  await tagFilter.click()
  await tagFilter.fill('Plate 14')
  await screenshot(page, 'board-tag-filter')
  await page.getByRole('option', { name: 'Build plates / Plate 14' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(requestCard(page, 'bulk-move-single-a')).toBeVisible()
  await expect(requestCard(page, 'bulk-move-single-b')).toHaveCount(0)
  await page.getByRole('button', { name: 'Build plates / Plate 14', exact: true }).click()

  await page.getByRole('button', { name: 'Tags', exact: true }).click()
  await manageTags.getByRole('button', { name: 'Edit Build plates / Plate 14' }).click()
  // Reparenting only happens by dragging in the list now, not from the edit form.
  await expect(manageTags.getByLabel('Parent')).toHaveCount(0)
  await manageTags.getByLabel('Name').fill('Plate 014')
  await manageTags.getByLabel('Color').click()
  await page.getByRole('option', { name: 'violet' }).click()
  await screenshot(page, 'manage-tags-edit')
  await manageTags.getByRole('button', { name: 'Save tag' }).click()
  await expect(manageTags).toBeHidden()
  await expect(requestCardTag(requestCard(page, 'bulk-move-single-a'), 'Build plates / Plate 014')).toHaveCount(1)
  await screenshot(page, 'manage-tags-saved')

  await page.getByRole('button', { name: 'Tags', exact: true }).click()

  // Dropping a nested tag near a top-level row, without dragging it right, makes it top-level too.
  const nestedTagRow = manageTags.locator('[data-slot="item"]').filter({ hasText: 'Plate 014' })
  const topLevelTagRow = manageTags.locator('[data-slot="item"]').filter({ hasText: 'Build plates' })
  const [nestedTagBox, topLevelTagBox] = await Promise.all([nestedTagRow.boundingBox(), topLevelTagRow.boundingBox()])
  expect(nestedTagBox).not.toBeNull()
  expect(topLevelTagBox).not.toBeNull()
  await page.mouse.move(nestedTagBox!.x + 20, nestedTagBox!.y + nestedTagBox!.height / 2)
  await page.mouse.down()
  await page.mouse.move(nestedTagBox!.x + 24, nestedTagBox!.y + nestedTagBox!.height / 2 + 4, { steps: 2 })
  await page.mouse.move(topLevelTagBox!.x + 10, topLevelTagBox!.y + topLevelTagBox!.height / 2, { steps: 12 })
  await page.mouse.up()
  await expect(manageTags.getByRole('button', { name: 'Edit Plate 014' })).toBeVisible()

  // Deleting a tag takes a confirmation, because it cascades to every nested tag.
  await manageTags.getByRole('button', { name: 'Delete Space Marines' }).click()
  const confirmTagDelete = page.getByRole('alertdialog', { name: 'Delete “Space Marines”?' })
  await expect(confirmTagDelete).toContainText('Prints lose this tag but keep their place on the board.')
  await confirmTagDelete.getByRole('button', { name: 'Delete tag' }).click()
  await expect(manageTags.getByRole('button', { name: 'Edit Space Marines' })).toHaveCount(0)
  await manageTags.getByRole('button', { name: 'Done' }).click()

  if (await page.getByRole('menuitem', { name: 'Add to plate' }).count()) {
    await expect(page.getByRole('button', { name: 'New group' })).toHaveCount(0)
    await dragCard(page, 'bulk-move-single-a', 'todo', 'up_next')
    await requestCard(page, 'bulk-move-single-a').click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Add to plate' })).toBeVisible()
    await screenshot(page, 'group-create-context-menu')
    await page.getByRole('menuitem', { name: 'Add to plate' }).click()
    const defaultGroup = page.getByRole('region', { name: 'Plate Group 1' })
    await expect(defaultGroup).toBeVisible()
    await screenshot(page, 'default-group-name')
    await defaultGroup.getByRole('heading', { name: 'Group 1' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const initialRename = page.getByRole('dialog', { name: 'Rename plate' })
    await initialRename.getByLabel('Plate name').fill('Dragon plate')
    await initialRename.getByRole('button', { name: 'Rename plate' }).click()
    const preparedGroup = page.locator('[data-status="up_next"]').getByRole('region', { name: 'Plate Dragon plate' })
    await expect(preparedGroup).toContainText('1 print')
    await expect(page.locator('[data-status="up_next"]').getByRole('region', { name: 'Plate Dragon plate' })).toBeVisible()
    await requestCard(page, 'bulk-move-a').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Add to plate' }).click()
    const upNextGroup = page.locator('[data-status="up_next"]').getByRole('region', { name: 'Plate Group 2' })
    await expect(upNextGroup).toBeVisible()
    await expect(preparedGroup).toHaveAttribute('data-group-color', 'blue')
    await expect(upNextGroup).toHaveAttribute('data-group-color', 'green')
    await preparedGroup.getByRole('button', { name: 'Collapse Dragon plate' }).click()
    await expect(preparedGroup.getByRole('button', { name: /bulk-move-single-a/ })).toHaveCount(0)
    await page.reload()
    await expect(preparedGroup.getByRole('button', { name: 'Expand Dragon plate' })).toBeVisible()
    await expect(preparedGroup).toHaveAttribute('data-group-color', 'blue')
    await preparedGroup.getByRole('button', { name: 'Expand Dragon plate' }).click()
    await screenshot(page, 'group-created-outside-queue')
    await upNextGroup.getByRole('heading', { name: 'Group 2' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete plate' }).click()
    await page.getByRole('alertdialog', { name: 'Delete “Group 2”?' }).getByRole('button', { name: 'Delete plate' }).click()
    const groupHeader = preparedGroup.getByRole('heading', { name: 'Dragon plate' })
    await dragOnto(preparedGroup.getByRole('button', { name: /bulk-move-single-a/ }), page.locator('[data-status="todo"] .column-body'))
    await expect(preparedGroup).toContainText('0 prints')
    await expect(page.locator('[data-status="todo"] .card').filter({ hasText: 'bulk-move-single-a' })).toBeVisible()
    await requestCard(page, 'bulk-move-single-a').click({ modifiers: [multipleSelectionModifier] })
    await requestCard(page, 'bulk-move-single-b').click({ modifiers: [multipleSelectionModifier] })
    await dragOnto(requestCard(page, 'bulk-move-single-a'), groupHeader)
    await expect(preparedGroup).toContainText('2 prints')
    await screenshot(page, 'multi-selection-added-to-group')
    const groupedBulkMoveA = preparedGroup.getByRole('button', { name: /bulk-move-single-a/ })
    await groupedBulkMoveA.click({ modifiers: [multipleSelectionModifier] })
    await requestCard(page, 'first-model').click({ modifiers: [multipleSelectionModifier] })
    await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
    await groupedBulkMoveA.click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Download models' })).toBeVisible()
    await screenshot(page, 'grouped-cross-column-selection')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await groupedBulkMoveA.click({ modifiers: [multipleSelectionModifier] })
    await requestCard(page, 'first-model').click({ modifiers: [multipleSelectionModifier] })
    await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
    await dragOnto(groupedBulkMoveA, page.locator('[data-status="in_progress"] .column-body'))
    const mixedGroupedMove = page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-single-a' })
    const mixedUngroupedMove = page.locator('[data-status="in_progress"] .card').filter({ hasText: 'first-model' })
    await expect(mixedGroupedMove).toBeVisible()
    await expect(mixedUngroupedMove).toBeVisible()
    await dragOnto(mixedUngroupedMove, page.locator('[data-status="todo"] .column-body'))
    await dragOnto(mixedGroupedMove, groupHeader)
    await dragOnto(preparedGroup.getByRole('button', { name: /bulk-move-single-a/ }), page.locator('[data-status="todo"] .column-body'))
    await expect(preparedGroup).toContainText('1 print')
    await dragOnto(preparedGroup.getByRole('button', { name: /bulk-move-single-b/ }), page.locator('[data-status="todo"] .column-body'))
    await expect(preparedGroup).toContainText('0 prints')
    await dragOnto(requestCard(page, 'bulk-move-a'), groupHeader, undefined, 0.5, true)
    const addCopies = page.getByRole('dialog', { name: 'Move copies' })
    await addCopies.getByLabel('Copies (of 2)').fill('1')
    await screenshot(page, 'group-copy-count-desktop')
    await addCopies.getByRole('button', { name: 'Move', exact: true }).click()
    await expect(preparedGroup).toContainText('1 print')
    const remainingBulkMoveA = page.locator('[data-status="up_next"] .virtual-list .card').filter({ hasText: 'bulk-move-a' })
    await expect(remainingBulkMoveA).toContainText('×1')
    await dragOnto(remainingBulkMoveA, page.locator('[data-status="in_progress"] .column-body'))
    await expect(page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-a' })).toContainText('×1')
    await expect(preparedGroup).toContainText('1 print')
    await dragOnto(
      page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-a' }),
      page.locator('[data-status="up_next"] .column-body'),
      undefined,
      0.9,
    )
    await expect(remainingBulkMoveA).toContainText('×1')
    await dragOnto(remainingBulkMoveA, groupHeader)
    await expect(preparedGroup).toContainText('2 prints')
    await dragOnto(
      preparedGroup.getByRole('button', { name: /bulk-move-a/ }),
      page.locator('[data-status="todo"] .column-body'),
      undefined,
      0.5,
      true,
    )
    await screenshot(page, 'group-remove-copy-count')
    await addCopies.getByLabel('Copies (of 2)').fill('1')
    await addCopies.getByRole('button', { name: 'Move', exact: true }).click()
    await expect(preparedGroup).toContainText('1 print')
    await expect(page.locator('[data-status="todo"] .card').filter({ hasText: 'bulk-move-a' })).toContainText('×1')
    await dragOnto(page.locator('[data-status="todo"] .card').filter({ hasText: 'bulk-move-a' }), groupHeader)
    await expect(addCopies).toHaveCount(0)
    await expect(preparedGroup).toContainText('2 prints')
    await screenshot(page, 'group-add-all-copies')
    await dragOnto(requestCard(page, 'bulk-move-b'), groupHeader)
    await expect(preparedGroup).toContainText('5 prints')
    await dragOnto(requestCard(page, 'bulk-move-single-c'), groupHeader)
    await expect(preparedGroup).toContainText('6 prints')
    const groupOrder = () =>
      preparedGroup.locator('button.card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-request-name')))
    await expect.poll(groupOrder).toEqual(['bulk-move-a', 'bulk-move-b', 'bulk-move-single-c'])
    await dragOnto(
      preparedGroup.getByRole('button', { name: /bulk-move-b/ }),
      preparedGroup.getByRole('button', { name: /bulk-move-a/ }),
      undefined,
      0.1,
    )
    await expect.poll(groupOrder).toEqual(['bulk-move-b', 'bulk-move-a', 'bulk-move-single-c'])
    await dragOnto(preparedGroup.getByRole('button', { name: /bulk-move-single-c/ }), groupHeader)
    await expect(preparedGroup).toContainText('6 prints')
    await dragOnto(
      preparedGroup.getByRole('button', { name: /bulk-move-single-c/ }),
      page.locator('[data-status="in_progress"] .column-body'),
    )
    await expect(preparedGroup).toContainText('5 prints')
    await expect(page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-single-c' })).toBeVisible()
    await dragOnto(
      page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-single-c' }),
      page.locator('[data-status="up_next"] .column-body'),
      undefined,
      0.95,
    )
    const movedBulkCard = page.locator('[data-status="up_next"] .card').filter({ hasText: 'bulk-move-single-c' })
    await expect(movedBulkCard).toBeVisible()
    await dragOnto(movedBulkCard, groupHeader)
    await expect(preparedGroup).toContainText('6 prints')
    await dragOnto(
      preparedGroup.getByRole('button', { name: /bulk-move-single-c/ }),
      page.locator('[data-status="up_next"] .column-body'),
      async () => await expect(page.locator('[data-status="up_next"] .column-body')).toHaveClass(/bg-blueprint/),
      0.9,
    )
    await expect(preparedGroup).toContainText('5 prints')
    await dragOnto(requestCard(page, 'bulk-move-single-c'), groupHeader)
    await expect(preparedGroup).toContainText('6 prints')
    await preparedGroup.getByRole('button', { name: /bulk-move-a/ }).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Select' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Select' }).click()
    await preparedGroup.getByRole('button', { name: /bulk-move-b/ }).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Add to selection' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Add to selection' }).click()
    await expect(preparedGroup.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
    await preparedGroup.getByRole('button', { name: /bulk-move-a/ }).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Download models' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Move', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible()
    await screenshot(page, 'group-multi-selection-actions')
    const groupedDownloadPromise = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: 'Download models' }).click()
    expect((await groupedDownloadPromise).suggestedFilename()).toBe('stlquest-models.zip')
    await preparedGroup.getByRole('button', { name: /bulk-move-a/ }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    const groupedBatchDelete = page.getByRole('alertdialog', { name: 'Delete 2 selected cards?' })
    await expect(groupedBatchDelete).toContainText('This removes 5 instances from the board and cannot be undone.')
    await groupedBatchDelete.getByRole('button', { name: 'Cancel' }).click()
    await screenshot(page, 'group-multi-selection')
    await dragOnto(preparedGroup.getByRole('button', { name: /bulk-move-a/ }), page.locator('[data-status="in_progress"] .column-body'))
    await expect(page.getByRole('dialog', { name: 'Move 2 selected requests' })).toHaveCount(0)
    await expect(preparedGroup).toContainText('1 print')
    await expect(page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-a' })).toBeVisible()
    await expect(page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-b' })).toBeVisible()
    await dragOnto(
      page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-a' }),
      page.locator('[data-status="up_next"] .column-body'),
      undefined,
      0.95,
    )
    await dragOnto(
      page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-b' }),
      page.locator('[data-status="up_next"] .column-body'),
      undefined,
      0.95,
    )
    await dragOnto(
      preparedGroup.getByRole('button', { name: /bulk-move-single-c/ }),
      page.locator('[data-status="post_processing"] .column-body'),
    )
    const finishingCard = page.locator('[data-status="post_processing"] .card').filter({ hasText: 'bulk-move-single-c' })
    await expect(finishingCard).toContainText('Dragon plate')
    await expect(page.locator('[data-status="post_processing"]').getByRole('region', { name: 'Plate Dragon plate' })).toHaveCount(0)
    await screenshot(page, 'plate-provenance-badge')
    await dragOnto(finishingCard, page.locator('[data-status="up_next"] .column-body'), undefined, 0.95)
    await expect(preparedGroup).toContainText('6 prints')
    await dragOnto(preparedGroup.locator('[data-group-drag-handle]'), page.locator('[data-status="in_progress"] .column-body'))
    const printingGroup = page.locator('[data-status="in_progress"]').getByRole('region', { name: 'Plate Dragon plate' })
    await expect(printingGroup).toBeVisible()
    await screenshot(page, 'print-group-desktop')
    await printingGroup.getByRole('heading', { name: 'Dragon plate' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const renameGroup = page.getByRole('dialog', { name: 'Rename plate' })
    await renameGroup.getByLabel('Plate name').fill('Dragon production plate')
    await renameGroup.getByRole('button', { name: 'Rename plate' }).click()
    const renamedGroup = page.getByRole('region', { name: 'Plate Dragon production plate' })
    await expect(renamedGroup).toBeVisible()
    await renamedGroup.getByRole('heading', { name: 'Dragon production plate' }).click({ button: 'right' })
    await screenshot(page, 'group-context-menu')
    await page.getByRole('menuitem', { name: 'Delete plate' }).click()
    const deleteGroup = page.getByRole('alertdialog', { name: 'Delete “Dragon production plate”?' })
    await expect(deleteGroup).toContainText('Only the plate association is removed. Every print stays on the board in its current stage.')
    await deleteGroup.getByRole('button', { name: 'Delete plate' }).click()
    await expect(renamedGroup).toHaveCount(0)
    await expect(page.locator('[data-status="in_progress"] .card').filter({ hasText: 'bulk-move-a' })).toBeVisible()
  }

  await upload(page, { name: 'bulk-delete-a', printType: 'Resin', buffer: boxStl('bulk-delete-a', 10, 10, 10) })
  await upload(page, { name: 'bulk-delete-b', printType: 'Resin', buffer: boxStl('bulk-delete-b', 10, 10, 10), quantity: 2 })
  await dragCard(page, 'bulk-delete-b', 'todo', 'up_next', true)
  const splitBatchMove = page.getByRole('dialog', { name: 'Move copies' })
  await splitBatchMove.getByLabel('Copies (of 2)').fill('1')
  await splitBatchMove.getByRole('button', { name: 'Move', exact: true }).click()
  await requestCard(page, 'bulk-delete-a').click({ modifiers: [multipleSelectionModifier] })
  await page
    .locator('[data-status="todo"] button.card')
    .filter({ hasText: 'bulk-delete-b' })
    .click({ modifiers: [multipleSelectionModifier] })
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-delete-b' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-delete-b' }).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Manage tags' })).toBeVisible()
  await screenshot(page, 'split-stack-multi-selection-tags')
  await page.getByRole('menuitem', { name: 'Manage tags' }).click()
  const batchTags = page.getByRole('dialog', { name: 'Tag prints' })
  await batchTags.getByLabel('Find or create tags').fill('Batch tag')
  await batchTags.getByLabel('Find or create tags').press('Enter')
  await expect(requestCardTag(requestCard(page, 'bulk-delete-a'), 'Batch tag')).toHaveCount(1)
  await expect(
    requestCardTag(page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-delete-b' }), 'Batch tag'),
  ).toHaveCount(1)
  await batchTags.getByRole('button', { name: 'Done' }).click()
  const splitUpNextCard = page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-delete-b' })
  await requestCard(page, 'bulk-delete-a').click({ modifiers: [multipleSelectionModifier] })
  await splitUpNextCard.click({ modifiers: [multipleSelectionModifier] })
  await splitUpNextCard.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Manage tags' }).click()
  await batchTags.getByLabel('Find or create tags').fill('Cross-stage tag')
  await batchTags.getByLabel('Find or create tags').press('Enter')
  await expect(requestCardTag(requestCard(page, 'bulk-delete-a'), 'Cross-stage tag')).toHaveCount(1)
  await expect(requestCardTag(splitUpNextCard, 'Cross-stage tag')).toHaveCount(1)
  await batchTags.getByLabel('Find or create tags').fill('Batch tag')
  await batchTags.getByLabel('Find or create tags').press('Enter')
  await expect(requestCardTag(splitUpNextCard, 'Batch tag')).toHaveCount(1)
  await screenshot(page, 'cross-stage-bulk-tags')
  await batchTags.getByRole('button', { name: 'Done' }).click()
  await requestCard(page, 'bulk-delete-a').click({ modifiers: [multipleSelectionModifier] })
  await page
    .locator('[data-status="todo"] button.card')
    .filter({ hasText: 'bulk-delete-b' })
    .click({ modifiers: [multipleSelectionModifier] })
  await page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-delete-b' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const batchDelete = page.getByRole('alertdialog', { name: 'Delete 2 selected cards?' })
  await expect(batchDelete).toContainText('This removes 2 instances from the board and cannot be undone.')
  await expect(batchDelete.getByText('bulk-delete-a')).toBeVisible()
  await expect(batchDelete.getByText('bulk-delete-b')).toBeVisible()
  await expect(batchDelete.getByText('1 instance', { exact: true })).toHaveCount(2)
  await expect(batchDelete.locator('img[src*="/api/thumbs/"]')).toHaveCount(2)
  await batchDelete.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('2 selected', { exact: true })).toBeHidden()
  await page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-delete-b' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await screenshot(page, 'bulk-delete-desktop')
  await batchDelete.getByRole('button', { name: 'Delete copies' }).click()
  await expect(requestCard(page, 'bulk-delete-a')).toHaveCount(0)
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'bulk-delete-b' })).toHaveCount(0)
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'bulk-delete-b' })).toContainText('×1')

  await page.setViewportSize({ width: 390, height: 720 })
  await longPress(requestCard(page, 'first-model'))
  await expect(page.getByRole('menuitem', { name: 'Select' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Select' }).click()
  await requestCard(page, 'large-order').click()
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(2)
  await longPress(requestCard(page, 'first-model'))
  await expect(page.getByRole('menuitem', { name: 'Remove from selection' })).toBeVisible()
  await screenshot(page, 'bulk-selection-mobile')
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  const mobileMove = page.getByRole('dialog', { name: 'Move 2 selected requests' })
  // Phones give dialogs the whole screen.
  expect(await mobileMove.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 720 })
  await screenshot(page, 'bulk-move-mobile')
  await mobileMove.getByRole('button', { name: 'Cancel' }).click()
  await longPress(requestCard(page, 'first-model'))
  await page.getByRole('menuitem', { name: 'Remove from selection' }).click()
  await longPress(requestCard(page, 'large-order'))
  await page.getByRole('menuitem', { name: 'Remove from selection' }).click()
  await longPress(requestCard(page, 'bulk-move-single-a'))
  await page.getByRole('menuitem', { name: 'Select' }).click()
  await longPress(requestCard(page, 'bulk-move-single-a'))
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Move 1 selected request' })).toBeVisible()
  await screenshot(page, 'bulk-move-single-destination-mobile')
  await page.getByRole('dialog', { name: 'Move 1 selected request' }).getByRole('button', { name: 'Cancel' }).click()
  await longPress(requestCard(page, 'bulk-move-single-a'))
  await page.getByRole('menuitem', { name: 'Remove from selection' }).click()
  await page.getByRole('button', { name: 'Select all in Queue' }).click()
  await expect(page.locator('[data-status="todo"] button.card[aria-pressed="true"]')).not.toHaveCount(0)
  await screenshot(page, 'column-click-selection')
  await page.keyboard.press('Escape')
  await expect(page.locator('button.card[aria-pressed="true"]')).toHaveCount(0)

  await page.setViewportSize({ width: 760, height: 480 })
  const pageHeightBeforeSort = await documentHeight(page)
  const sortTrigger = page.getByRole('button', { name: 'Sort requests: Requester priorities' })
  await sortTrigger.focus()
  await sortTrigger.press('Enter')
  const sortMenu = page.getByRole('menu', { name: 'Sort requests' })
  await expectPopoverWithinViewport(page, sortMenu)
  expect(await documentHeight(page)).toBe(pageHeightBeforeSort)
  await expect(page.getByRole('menuitemradio', { name: /Largest|Smallest/ })).toHaveCount(0)
  await expect(page.getByRole('menuitemradio', { name: 'Requester priorities' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Round robin' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sortMenu).toBeHidden()
  await expect(sortTrigger).toBeFocused()

  await sortTrigger.press('Space')
  await expect(page.getByRole('menuitemradio', { name: 'Requester priorities' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Round robin' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Oldest first' })).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByRole('button', { name: 'Sort requests: Oldest first' })).toBeFocused()

  const oldestFirstTrigger = page.getByRole('button', { name: 'Sort requests: Oldest first' })
  await oldestFirstTrigger.press('Enter')
  await expect(page.getByRole('menuitemradio', { name: 'Requester priorities' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Newest first' })).toBeFocused()
  await screenshot(page, 'grouped-sort-options')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Sort requests: Newest first' })).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'large-order' })).toBeVisible()
  await dragCard(page, 'large-order', 'todo', 'up_next', true)
  await page.getByRole('dialog', { name: 'Move copies' }).getByLabel('Copies (of 3)').fill('1')
  await page.getByRole('dialog', { name: 'Move copies' }).getByRole('button', { name: 'Move', exact: true }).click()
  await dragCard(page, 'large-order', 'todo', 'in_progress', true)
  await page.getByRole('dialog', { name: 'Move copies' }).getByLabel('Copies (of 2)').fill('1')
  await page.getByRole('dialog', { name: 'Move copies' }).getByRole('button', { name: 'Move', exact: true }).click()
  for (const status of ['todo', 'up_next', 'in_progress']) {
    await expect(page.locator(`[data-status="${status}"] button.card`).filter({ hasText: 'large-order' })).toContainText('×1 of 3')
  }
  await dragCardOntoCard(page, 'large-order', 'todo', 'up_next')
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'large-order' })).toHaveCount(0)
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'large-order' })).toContainText('×2 of 3')
  await expect(page.locator('[data-status="in_progress"] button.card').filter({ hasText: 'large-order' })).toContainText('×1 of 3')
  await screenshot(page, 'unchanged-copy-stays-still')
  await screenshot(page, 'up-next-stage')
  await moveCard(page, 'large-order', 'up_next', 'in_progress')
  await expect(page.locator('[data-status="in_progress"] button.card').filter({ hasText: 'large-order' })).toBeVisible()

  await requestCard(page, 'first-model').click()
  await expect(page.getByRole('dialog', { name: 'first-model' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('combobox', { name: 'Printer', exact: true })).toContainText(printerName)
  await screenshot(page, 'request-editor-layout')
  await page.getByRole('combobox', { name: 'Printer', exact: true }).click()
  await expect(page.getByRole('option', { name: 'Resin', exact: true })).toHaveCount(0)
  await page.getByRole('option', { name: printerName, exact: true }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const assignedCard = requestCard(page, 'first-model')
  await expect(assignedCard).toContainText(printerName)
  const printerLabel = assignedCard.getByTitle(printerName)
  await expect(printerLabel).toBeVisible()
  expect(await printerLabel.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  const [printerBox, countBox] = await Promise.all([
    printerLabel.boundingBox(),
    assignedCard.getByText('×1', { exact: true }).boundingBox(),
  ])
  expect(printerBox?.y).toBe(countBox?.y)
  await screenshot(page, 'fair-queue-printer-assignment')

  await assignedCard.click()
  const requestEditor = page.getByRole('dialog', { name: 'first-model' })
  const downloadStl = requestEditor.getByRole('link', { name: 'Download model' })
  await downloadStl.scrollIntoViewIfNeeded()
  await expect(downloadStl).toBeVisible()
  await expect(requestEditor.getByRole('button', { name: 'Move' })).toBeVisible()
  await screenshot(page, 'build-plate-prep-action')
  await requestEditor.getByRole('button', { name: 'Move' }).click()
  const prepMove = page.getByRole('dialog', { name: 'Move copies' })
  await expect(prepMove.getByLabel('Destination')).toContainText('Up next')
  await prepMove.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(prepMove).toBeHidden()
  await expect(requestEditor).toBeHidden()
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: 'first-model' })).toBeVisible()
  await screenshot(page, 'card-move-closes-dialog')
  await dragCard(page, 'first-model', 'up_next', 'todo')

  // Regression: a stalled model fetch must surface an error with a retry instead of
  // sitting on "loading model…" forever and leaving the modal dead to clicks.
  await page.route('**/api/files/**', () => {}) // never fulfils — simulates a hung asset-store read
  await requestCard(page, 'first-model').click()
  await expect(page.getByText('loading model…')).toBeVisible()
  // The modal's controls stay usable while the model load is in flight.
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled()
  await expect(page.getByText("couldn't load this model")).toBeVisible({ timeout: 30_000 })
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

  await upload(page, { name: 'oversized-model', printType: 'Resin', buffer: boxStl('oversized-model', 150, 150, 100) })
  await expect(requestCard(page, 'oversized-model').getByLabel('Fits no printer')).toBeVisible({ timeout: 30_000 })
  await screenshot(page, 'oversized-model-alert')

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
  await page.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(page.getByText('Uploads are paused while storage is moving. Wait for the migration to finish.')).toBeVisible({
    timeout: 15_000,
  })
  await screenshot(page, 'upload-paused-during-migration')
  await page.unroute('**/api/upload')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('alertdialog', { name: 'Discard this draft?' }).getByRole('button', { name: 'Discard' }).click()

  // A file moved away mid-upload fails with an explanation, and its upload is deleted so it frees the owner's slot.
  const movingModel = test.info().outputPath('moved-upload.stl')
  await fs.writeFile(movingModel, boxStl('moved-upload', 10, 10, 10))
  await page.route('**/api/upload/*', async (route) => {
    if (route.request().method() !== 'PATCH') return await route.continue()
    await fs.rename(movingModel, `${movingModel}.moved`).catch(() => undefined)
    await route.abort('connectionreset')
  })
  await page.getByRole('button', { name: 'Add a print' }).click()
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page.locator('input[type=file]').setInputFiles(movingModel)
  const movedPrintType = page.getByLabel('Print type for moved-upload')
  if (await movedPrintType.count()) await choose(movedPrintType, 'Resin')
  const deleted = page.waitForRequest((request) => request.method() === 'DELETE' && request.url().includes('/api/upload/'))
  await page.getByRole('button', { name: 'Add 1 print' }).click()
  await deleted
  const movedMessage = page.getByText('This file was moved, renamed, or changed after you added it. Remove it and add it again.')
  await expect(movedMessage).toBeVisible({ timeout: 30_000 })
  await movedMessage.scrollIntoViewIfNeeded()
  await screenshot(page, 'upload-file-moved')
  await page.unroute('**/api/upload/*')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('alertdialog', { name: 'Discard this draft?' }).getByRole('button', { name: 'Discard' }).click()

  // A model the browser cannot render keeps its placeholder, which names the model's own format.
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'unreadable.obj', mimeType: 'model/obj', buffer: Buffer.from('v 0 0 0\nf 1 2 3\n') })
  await expect(page.getByRole('dialog', { name: 'Add a print' }).getByText('obj', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('alertdialog', { name: 'Discard this draft?' }).getByRole('button', { name: 'Discard' }).click()

  await page.setViewportSize({ width: 760, height: 480 })
  const pageHeightBeforeFilters = await documentHeight(page)
  await page.getByRole('button', { name: 'Filters' }).click()
  await expectPopoverWithinViewport(page, page.locator('[data-slot="popover-content"]'))
  expect(await documentHeight(page)).toBe(pageHeightBeforeFilters)
  await screenshot(page, 'compact-board-filters')
  const requesterFilter = page.getByPlaceholder('Anyone')
  await requesterFilter.click()
  await page.getByRole('option', { name: /^Owner · \d+$/ }).click()
  await expect(requesterFilter).toHaveValue(/^Owner · \d+$/)
  await page.getByRole('button', { name: 'Done' }).click()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(page.getByRole('button', { name: 'Owner', exact: true })).toBeVisible()
  await screenshot(page, 'requester-filter-labels')

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('link', { name: 'Printers' }).click()
  await expect(page.getByText('Manage the machines available for print assignment.')).toBeVisible()
  await expect
    .poll(() =>
      page
        .getByRole('button', { name: `Edit ${printerName}` })
        .locator('img')
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0)
  await expect(page.getByLabel(/Usable width|Planning and material assumptions/)).toHaveCount(0)
  await screenshot(page, 'printer-assignment-settings')
  await page.getByRole('button', { name: `Edit ${printerName}` }).click()
  await page.getByRole('dialog', { name: printerName }).getByRole('button', { name: 'Archive', exact: true }).click()
  const archivePrinterDialog = page.getByRole('alertdialog', { name: `Archive “${printerName}”?` })
  await expect(archivePrinterDialog.getByText('completed prints will continue to show it')).toBeVisible()
  // Archiving stores one printer, which can finish before a saving state is ever seen, so only the outcome is checked.
  await archivePrinterDialog.getByRole('button', { name: 'Archive printer' }).click()
  await expect(page.getByText('Archived printers', { exact: true })).toBeVisible()
  await expect(page.locator('[data-slot="settings-page"]')).toHaveAttribute('data-saving', 'false')
  await expect(page.getByText(printerName)).toBeVisible()
  await screenshot(page, 'archived-printer-settings')
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 900 })
    await expectTablesFitWidth(page)
    await expectWithinViewportWidth(page, page.getByRole('button', { name: 'Restore printer' }))
    await screenshot(page, `archived-printer-settings-${width}`)
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole('button', { name: 'Restore printer' }).click()
  await expect(page.getByText('Archived printers', { exact: true })).toHaveCount(0)
  await expect(page.locator('[data-slot="settings-page"]')).toHaveAttribute('data-saving', 'false')
  // Rows only open the printer, so narrow screens keep each one a single tap target and edit in the dialog.
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 900 })
    const printer = page.getByRole('button', { name: `Edit ${printerName}` })
    await expectWithinViewportWidth(page, printer)
    await printer.click()
    const printerDialog = page.getByRole('dialog', { name: printerName })
    await expectWithinViewportWidth(page, printerDialog.getByLabel('Name', { exact: true }))
    await expectWithinViewportWidth(page, printerDialog.getByRole('button', { name: 'Done' }))
    if (width === 320) expect((await printerDialog.boundingBox())?.width).toBe(320)
    await screenshot(page, `printer-settings-${width}`)
    await printerDialog.getByRole('button', { name: 'Done' }).click()
    await expect(printerDialog).toHaveCount(0)
  }
  await page.setViewportSize({ width: 1280, height: 720 })

  await page.getByRole('link', { name: 'Storage' }).click()
  await page.getByRole('button', { name: 'Edit current storage' }).click()
  const populatedStorageRoot = page.getByLabel('Folder')
  const originalStorageRoot = await populatedStorageRoot.inputValue()
  const workspaceStorageRoot = await findWorkspaceStorageRoot(originalStorageRoot)
  const strandedModel = path.join(workspaceStorageRoot, createAssetKey(firstRequestId!, 'first-model.stl'))
  const strandedBytes = boxStl('first-model', 10, 10, 10)
  await populatedStorageRoot.fill(`${originalStorageRoot}-migrated`)
  await page.getByRole('button', { name: 'Save storage' }).click()
  const migrationReview = page.getByRole('alertdialog', { name: 'Move your files to the new location?' })
  await expect(migrationReview.getByText(originalStorageRoot, { exact: true })).toBeVisible()
  await migrationReview.getByRole('button', { name: 'Copy files and switch' }).click()
  await expect(page.getByText(/Starting migration…|Migrating storage|Migration completed/).first()).toBeVisible()
  await screenshot(page, 'storage-migration-starting')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Board' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Leave without saving?' })).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('link', { name: 'Storage' }).click()
  await expect(
    page.getByText(/The original storage remains active until verification completes.|Migration completed/).first(),
  ).toBeVisible()
  await expect(page.getByText('Migration completed', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(populatedStorageRoot).toHaveValue(`${originalStorageRoot}-migrated`)
  await populatedStorageRoot.fill(originalStorageRoot)
  await page.getByRole('button', { name: 'Save storage' }).click()
  const populatedDestinationReview = page.getByRole('alertdialog', { name: 'That folder is not empty' })
  await expect(populatedDestinationReview.getByText(/\d+ files? and \d+ folders? \(/).first()).toBeVisible()
  await populatedDestinationReview.getByText('See what is already there').click()
  await expect(populatedDestinationReview.locator('li').first()).toBeVisible()
  await screenshot(page, 'storage-destination-contents')
  const deleteFirst = populatedDestinationReview.getByRole('button', { name: /Delete everything there first/ })
  await deleteFirst.click()
  await expect(deleteFirst).toHaveAttribute('aria-pressed', 'true')
  // The destructive path stays disabled until the consequence is acknowledged, without a second stacked dialog.
  const switchAndDelete = populatedDestinationReview.getByRole('button', { name: 'Delete and switch' })
  await expect(switchAndDelete).toBeDisabled()
  await screenshot(page, 'storage-destination-delete-choice')
  await populatedDestinationReview.getByText('deleted for good').click()
  await switchAndDelete.click()
  await expect(populatedDestinationReview).toHaveCount(0)
  await expect(page.getByText('Migrating storage')).toBeVisible()
  await expect(page.getByText('Migration completed', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(populatedStorageRoot).toHaveValue(originalStorageRoot)

  // A migration whose destination is gone for good must still leave a way to choose another one:
  // the retry button alone is a dead end. Removing a model the requests still reference fails the
  // copy deterministically, because the source is enumerated from the database.
  await removeStoredModel(strandedModel)
  await populatedStorageRoot.fill(`${originalStorageRoot}-stranded`)
  await page.getByRole('button', { name: 'Save storage' }).click()
  const strandedReview = page.getByRole('alertdialog', { name: 'Move your files to the new location?' })
  await strandedReview.getByRole('button', { name: 'Copy files and switch' }).click()
  await expect(page.getByText('Migration failed', { exact: true })).toBeVisible({ timeout: 30_000 })
  // Reopening the page is the dead end: no provider is half-chosen any more, so the failed
  // migration is all that decides what renders.
  await page.reload()
  await expect(page.getByText('Migration failed', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry migration' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Location' })).toBeVisible()
  await expect(page.getByRole('button', { name: /A folder on this server/ })).toBeVisible()
  await screenshot(page, 'storage-migration-failed-options')
  await page.getByRole('button', { name: 'Edit current storage' }).click()
  await writeStoredModel(strandedModel, strandedBytes)
  await page.getByRole('button', { name: 'Retry migration' }).click()
  await expect(page.getByText('Migration completed', { exact: true })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Edit current storage' }).click()
  await expect(page.getByLabel('Folder')).toHaveValue(`${originalStorageRoot}-stranded`)
  await page.getByLabel('Folder').fill(originalStorageRoot)
  await page.getByRole('button', { name: 'Save storage' }).click()
  const strandedRestore = page.getByRole('alertdialog', { name: /Move your files to the new location\?|That folder is not empty/ })
  await strandedRestore
    .getByRole('button', { name: /Copy files and switch|Delete and switch/ })
    .first()
    .click()
  await expect(page.getByText('Migration completed', { exact: true })).toBeVisible({ timeout: 30_000 })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Choose where your models live' })).toHaveCount(0)
  await expect(page.locator('[data-status="todo"]').first()).toBeVisible()

  await page.goto('/about')
  await expect(page.getByText('STL Quest is open source under the GNU Affero General Public License v3.0.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute(
    'href',
    'https://github.com/richardsolomou/stl.quest/tree/main',
  )
  await screenshot(page, 'about-agpl-source')

  await page.goto('/admin/integrations')
  await page.setViewportSize({ width: 1280, height: 1000 })
  await expect(page.getByText('Workspace access is granted by invitation or direct addition by a super admin.')).toBeVisible()
  await expect(page.getByText('Existing accounts can join a workspace by invitation or be added directly by a super admin.')).toBeVisible()
  await screenshot(page, 'integration-storage-providers')
  await expect(page.getByText('Local folders')).toHaveCount(0)
  const dropboxIntegration = page.getByRole('region', { name: 'Dropbox' })
  await dropboxIntegration.getByRole('button', { name: 'Set up app' }).click()
  const dropboxDialog = page.getByRole('dialog', { name: 'Set up the Dropbox app' })
  await dropboxDialog.getByLabel('App key').fill('test-app-key')
  await dropboxDialog.getByLabel('App secret').fill('test-app-secret')
  await dropboxDialog.getByRole('button', { name: 'Save' }).click()
  await expect(dropboxIntegration.getByText('Available to workspaces')).toBeVisible()
  await dropboxIntegration.getByRole('switch', { name: 'Disable Dropbox' }).click()
  await expect(dropboxIntegration.getByText('Disabled', { exact: true })).toBeVisible()
  await screenshot(page, 'integration-cloud-provider-disabled')
  await dropboxIntegration.getByRole('switch', { name: 'Enable Dropbox' }).click()
  await expect(dropboxIntegration.getByText('Available to workspaces')).toBeVisible()
  await screenshot(page, 'integration-account-access-copy')
  const googleIntegration = page.getByRole('region', { name: 'Google', exact: true })
  await googleIntegration.getByRole('button', { name: 'Set up app' }).click()
  const googleDialog = page.getByRole('dialog', { name: 'Configure Google' })
  await googleDialog.getByLabel('Client ID').fill('test-client-id')
  await googleDialog.getByLabel('Client secret').fill('test-client-secret')
  await googleDialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(googleDialog).not.toBeVisible()
  let finishProviderTest!: () => void
  const providerTestResponse = new Promise<void>((resolve) => {
    finishProviderTest = resolve
  })
  await page.route('**/api/auth/link-social', async (route) => {
    await providerTestResponse
    await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'Provider test rejected' }) })
  })
  await googleIntegration.getByRole('button', { name: 'Test sign-in' }).click()
  await expect(googleIntegration.getByRole('button', { name: 'Testing sign-in…' })).toBeDisabled()
  finishProviderTest()
  await expect(googleIntegration.getByText('Provider test rejected')).toBeVisible()
  await expect(googleIntegration.getByRole('button', { name: 'Test sign-in' })).toBeEnabled()
  await page.unroute('**/api/auth/link-social')
  await page.goto('/admin/integrations?authTest=oidc&authTestFailed=true&error=access_denied')
  await expect(
    page
      .getByRole('region', { name: 'OpenID Connect', exact: true })
      .getByText('The provider denied or cancelled the authorization request. Try again and approve access for STL Quest in the provider.'),
  ).toBeVisible()
  await expect(page.getByRole('region', { name: 'OpenID Connect', exact: true }).locator('pre code')).toHaveText('access_denied')
  await page.goto('/admin/integrations?authTest=oidc&authTestFailed=true&error=unable_to_link_account')
  await expect(page.getByText('The provider account could not be linked.', { exact: false })).toBeVisible()
  await expect(page.getByRole('region', { name: 'OpenID Connect', exact: true }).locator('pre code')).toHaveText('unable_to_link_account')
  let oidcIssuer = ''
  const discovery = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(
      JSON.stringify({
        issuer: oidcIssuer,
        authorization_endpoint: `${oidcIssuer}/authorize`,
        token_endpoint: `${oidcIssuer}/token`,
        jwks_uri: `${oidcIssuer}/jwks`,
      }),
    )
  })
  await new Promise<void>((resolve) => discovery.listen(0, '0.0.0.0', resolve))
  try {
    const address = discovery.address()
    if (!address || typeof address === 'string') throw new Error('OIDC test discovery did not listen on a port')
    const host = process.env.PLAYWRIGHT_FAST_SERVER || process.env.PLAYWRIGHT_DEV_SERVER ? '127.0.0.1' : 'host.docker.internal'
    oidcIssuer = `http://${host}:${address.port}`
    await page.goto('/admin/integrations?authTest=oidc&authTestFailed=true&error=access_denied')
    const oidcIntegration = page.getByRole('region', { name: 'OpenID Connect', exact: true })
    await expect(oidcIntegration.locator('pre code')).toHaveText('access_denied')
    await oidcIntegration.getByRole('button', { name: 'Set up app' }).click()
    const oidcDialog = page.getByRole('dialog', { name: 'Configure OpenID Connect' })
    await oidcDialog.getByLabel('Client ID').fill('oidc-test-client')
    await oidcDialog.getByLabel('Client secret').fill('oidc-test-secret')
    await oidcDialog.getByLabel('Issuer URL', { exact: true }).fill(oidcIssuer)
    const allowSignup = oidcDialog.getByRole('switch', { name: 'Allow account creation on sign-in' })
    await expect(allowSignup).toBeChecked()
    await allowSignup.click()
    await oidcDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(oidcDialog).not.toBeVisible()
    await expect(oidcIntegration.locator('pre code')).toHaveCount(0)
    await expect(page).toHaveURL(/\/admin\/integrations$/)
    await oidcIntegration.getByRole('button', { name: 'Edit app' }).click()
    await expect(allowSignup).not.toBeChecked()
    await expect(oidcDialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await allowSignup.click()
    await oidcDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(oidcDialog).not.toBeVisible()
    await oidcIntegration.getByRole('button', { name: 'Edit app' }).click()
    await expect(allowSignup).toBeChecked()
    await oidcDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  } finally {
    await new Promise<void>((resolve, reject) => discovery.close((error) => (error ? reject(error) : resolve())))
  }
  await page.goto('/admin/integrations')

  await page
    .locator('[data-slot="settings-section"]')
    .filter({ hasText: 'Outbound email' })
    .getByRole('button', { name: 'Set up SMTP' })
    .click()
  await expect(page.getByLabel('Security')).toContainText('STARTTLS')
  await expectDialogButtonClickSurvivesScrollbar(page)
  await screenshot(page, 'smtp-security-label')
  await page.getByRole('button', { name: 'Cancel' }).click()

  await page.goto('/')
  const linkedName = 'MakerWorld articulated dragon'
  const linkedNotes = 'Blue filament for Maya'
  const linkedUrl = 'https://makerworld.com/en/models/12345'
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const linkedDialog = page.getByRole('dialog', { name: 'Add a print' })
  await linkedDialog.getByRole('button', { name: 'Add from link' }).click()
  await linkedDialog.getByLabel('Title').fill(linkedName)
  await linkedDialog.getByLabel('Source link').fill(linkedUrl)
  await linkedDialog.getByLabel('Notes').fill(linkedNotes)
  await linkedDialog.getByRole('button', { name: 'Add to queue' }).click()
  const linkedCard = requestCard(page, linkedName)
  await expect(linkedCard).toBeVisible()
  await expect(linkedCard.getByLabel('Linked print')).toBeVisible()
  await expect(linkedCard).toContainText(linkedNotes)
  await linkedCard.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /Download model/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await linkedCard.click()
  const linkedRequest = page.getByRole('dialog', { name: linkedName })
  await expect(linkedRequest.getByText('Link only — no model file is stored.')).toBeVisible()
  await expect(linkedRequest.getByRole('link', { name: 'Open source link' })).toHaveAttribute('href', linkedUrl)
  await expect(linkedRequest.getByText(linkedNotes)).toBeVisible()
  await expect(linkedRequest.getByLabel('Notes')).toHaveCount(0)
  await expect(linkedRequest.getByRole('link', { name: 'Download model' })).toHaveCount(0)
  await screenshot(page, 'linked-request-read-view')

  // A link whose site gives no cover takes a picture someone supplies, and the card shows it in place of the link glyph.
  await linkedRequest
    .getByRole('button', { name: 'Choose image' })
    .locator('input[type=file]')
    .setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(COVER_PNG, 'base64') })
  await expect(linkedRequest.getByRole('button', { name: 'Replace cover' })).toBeVisible()
  const linkedCover = linkedCard.locator('img.thumb')
  await expect.poll(() => linkedCover.evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)
  await expect(linkedCard.getByLabel('Linked print')).toHaveCount(0)
  await screenshot(page, 'linked-request-cover-added')

  // A saved link becomes a real print once its model arrives, keeping its queue position and history.
  await linkedRequest.getByRole('button', { name: 'Edit' }).click()
  await linkedRequest
    .locator('input[type=file]')
    .setInputFiles({ name: 'linked-model.stl', mimeType: 'model/stl', buffer: boxStl('linked-model', 12, 12, 12) })
  await expect(linkedRequest.getByText('linked-model.stl')).toBeVisible()
  await linkedRequest.getByRole('button', { name: 'Save changes' }).click()
  await expect(linkedRequest.getByRole('link', { name: 'Download model' })).toBeVisible({ timeout: 30_000 })
  await expect(linkedRequest.getByText('Link only — no model file is stored.')).toHaveCount(0)
  await expect(linkedRequest.getByRole('link', { name: 'Open source link' })).toHaveAttribute('href', linkedUrl)
  await expect(linkedCard.getByLabel('Linked print')).toHaveCount(0)
  await screenshot(page, 'linked-request-model-attached')
  const linkedThumbnail = linkedCard.locator('.thumb img')
  await expect.poll(() => linkedThumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)
  const thumbnailBeforeReplace = (await linkedThumbnail.getAttribute('src'))!

  // The stored model is swapped from the editor, and nothing moves until the save.
  const linkedDownload = (await linkedRequest.getByRole('link', { name: 'Download model' }).getAttribute('href'))!
  const linkedEstimate = linkedRequest.getByRole('region', { name: 'Estimate', exact: true }).locator('strong')
  const estimateBeforeReplace = (await linkedEstimate.textContent())!
  // The saved calculator setup prices the estimate for admins, and hands the same job to the calculator.
  await expect(linkedRequest.getByText('Estimated cost')).toBeVisible()
  await expect(linkedRequest.getByRole('link', { name: 'Open in calculator' })).toHaveAttribute(
    'href',
    /\/calculator\?printType=\w+&material=[\d.]+&unit=\w+&hours=[\d.]+&plates=\d+/,
  )
  await screenshot(page, 'request-cost-estimate')
  await linkedRequest.getByRole('button', { name: 'Edit' }).click()
  await linkedRequest.getByRole('button', { name: 'Remove the current model' }).click()
  await expect(linkedRequest.getByRole('button', { name: 'Choose the model that replaces it' })).toBeVisible()
  await screenshot(page, 'model-cleared-in-editor')
  await linkedRequest
    .locator('input[type=file]')
    .setInputFiles({ name: 'linked-model-v2.stl', mimeType: 'model/stl', buffer: boxStl('linked-model-v2', 30, 30, 30) })
  await expect(linkedRequest.getByText('linked-model-v2.stl')).toBeVisible()
  await screenshot(page, 'model-staged-in-editor')
  expect(await (await page.request.get(linkedDownload)).text()).toContain('solid linked-model\n')
  // Hold the first upload chunk so the save button's progress is observable rather than a lucky frame.
  let heldChunk = false
  await page.route('**/api/upload/**', async (route) => {
    if (heldChunk || route.request().method() !== 'PATCH') return await route.continue()
    heldChunk = true
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    await route.continue()
  })
  await linkedRequest.getByRole('button', { name: 'Save changes' }).click()
  await expect(linkedRequest.getByRole('button', { name: /Uploading model…/ })).toBeVisible()
  await scrollToBottom(linkedRequest)
  await screenshot(page, 'model-uploading')
  await expect
    .poll(async () => await (await page.request.get(linkedDownload)).text(), { timeout: 30_000 })
    .toContain('solid linked-model-v2')
  await page.unroute('**/api/upload/**')
  // The estimate is worked out again from the new mesh rather than carrying the old model's numbers.
  await expect(linkedEstimate).not.toHaveText(estimateBeforeReplace, { timeout: 30_000 })
  // Stored assets are cached for a year against a URL keyed by request id, so the swap has to move that URL
  // or every already-rendered board keeps painting the old model.
  await expect(linkedThumbnail).not.toHaveAttribute('src', thumbnailBeforeReplace, { timeout: 30_000 })
  await expect(linkedRequest.getByRole('link', { name: 'Open source link' })).toHaveAttribute('href', linkedUrl)
  await expect(linkedRequest.getByText(linkedNotes)).toBeVisible()
  await screenshot(page, 'linked-request-model-replaced')

  // A file dropped while a print is open stages it on that print, rather than opening the add dialog.
  await startFileDrag(linkedRequest, 'linked-model-v3.stl', boxStl('linked-model-v3', 8, 8, 8).toString())
  await expect(page.getByText('Drop a model to replace this one')).toBeVisible()
  await screenshot(page, 'model-drop-on-open-print')
  await dropDraggedFile(linkedRequest)
  await expect(linkedRequest.getByText('linked-model-v3.stl')).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Add a print' })).toHaveCount(0)
  await linkedRequest.getByRole('button', { name: 'Remove the chosen model' }).click()
  await linkedRequest.getByRole('button', { name: 'Keep the current model' }).click()
  await expect(linkedRequest.getByText('linked-model-v3.stl')).toHaveCount(0)

  await linkedRequest.getByLabel('Notes').fill(`${linkedNotes} — 0.2 mm layer height`)
  await linkedRequest.getByRole('button', { name: 'Save changes' }).click()
  await expect(linkedCard).toContainText('0.2 mm layer height')
  await dragCard(page, linkedName, 'todo', 'up_next')
  await expect(page.locator('[data-status="up_next"] button.card').filter({ hasText: linkedName })).toBeVisible()
  await screenshot(page, 'linked-request-board-card')

  await requestCard(page, 'tagged-cohorts').first().click()
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Delete “tagged-cohorts”?' }).getByRole('button', { name: 'Delete request' }).click()

  await upload(page, { name: 'archive-me', printType: 'Resin', buffer: boxStl('archive-me', 10, 10, 10) })
  await requestCard(page, 'archive-me').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  const archiveMove = page.getByRole('dialog', { name: 'Move copies' })
  await choose(archiveMove.getByLabel('Destination'), 'Ready')
  await archiveMove.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(archiveMove).toBeHidden()
  await expect(page.locator('[data-status="todo"] button.card').filter({ hasText: 'archive-me' })).toHaveCount(0)
  await expect(page.locator('[data-status="done"] button.card').filter({ hasText: 'archive-me' })).toBeVisible()
  await page.locator('[data-status="done"] button.card').filter({ hasText: 'archive-me' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Archive' }).click()
  const archiveRow = page.locator('.virtual-row').filter({ hasText: 'archive-me' })
  await expect(archiveRow).toBeVisible()
  await expect(page.getByText('Nothing is archived yet')).toHaveCount(0)
  await screenshot(page, 'archive-view')
  await archiveRow.getByRole('button', { name: 'Move back' }).click()
  await expect(archiveRow).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Board' }).click()
  await expect(page.locator('[data-status="done"] button.card').filter({ hasText: 'archive-me' })).toBeVisible()

  await page.goto('/settings/board')
  const autoArchive = page.getByRole('switch', { name: 'Archive Ready prints automatically' })
  await expect(autoArchive).not.toBeChecked()
  await autoArchive.click()
  const autoArchiveDays = page.getByLabel('Days after Ready')
  await expect(autoArchiveDays).toHaveValue('30')
  // Settings save as they change, and the page header says when they have.
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
  await autoArchiveDays.fill('14')
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'board-auto-archive-settings')
  await page.reload()
  await expect(page.getByLabel('Days after Ready')).toHaveValue('14')
  await page.getByRole('switch', { name: 'Archive Ready prints automatically' }).click()
  await expect(page.getByLabel('Days after Ready')).toHaveCount(0)

  // Automatic printer assignment is on until a workspace turns it off, and the choice survives a reload.
  const automaticAssignment = page.getByRole('switch', { name: 'Assign printers automatically' })
  await expect(automaticAssignment).toBeChecked()
  await automaticAssignment.click()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'board-printer-assignment-settings')
  await page.reload()
  await expect(page.getByRole('switch', { name: 'Assign printers automatically' })).not.toBeChecked()
  await page.getByRole('switch', { name: 'Assign printers automatically' }).click()
  await expect(autosaveStatus(page)).toHaveText('Saved')

  // Usage tracking is opt-in, and a second printer turns Start into a choice of printer.
  await page.getByRole('switch', { name: 'Track usage and stock' }).click()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  // Several colours of one catalogue filament are added together at one price and amount on hand, then list under their product.
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Consumables' }).click()
  await page.getByRole('button', { name: 'Add filament' }).click()
  await page.getByRole('textbox', { name: 'Search by brand, name, or type' }).fill('Prusament PLA')
  await page.getByRole('button', { name: 'Add Prusament PLA', exact: true }).click()
  const newColours = page.getByRole('dialog', { name: 'Prusament PLA' })
  await expect(newColours.getByText('Needs a colour and a price to save')).toBeVisible()
  await expect(newColours.getByRole('button', { name: 'Galaxy Silver (in your list)' })).toBeVisible()
  await expect(newColours.getByRole('combobox', { name: 'Slicer' })).toBeVisible()
  // A price typed before the colours never saves the first colour alone, however long the second takes.
  await newColours.getByLabel('Price (€/kg)').fill('28')
  await newColours.getByRole('button', { name: 'Lipstick Red' }).click()
  await page.waitForTimeout(1_000)
  await page.getByRole('dialog', { name: 'Prusament PLA · Lipstick Red' }).getByRole('button', { name: 'Azure Blue' }).click()
  const severalColours = page.getByRole('dialog', { name: 'Prusament PLA · 2 colours' })
  await severalColours.getByLabel('On hand per colour (kg)').fill('1')
  await screenshot(page, 'filament-colours-dialog')
  await severalColours.getByRole('button', { name: 'Add 2 colours' }).click()
  await expect(page.getByText('Added 2 colours of Prusament PLA')).toBeVisible()
  const prusament = page.getByRole('button', { expanded: false }).filter({ hasText: '3 colours' })
  await expect(prusament).toContainText('€28.00–€30.00/kg')
  await prusament.click()
  await expect(page.getByRole('button', { name: 'Edit Prusament PLA · Lipstick Red' })).toContainText('1 kg')
  await screenshot(page, 'filament-product-group')
  // A price changed on one colour can be given to the product's other colours.
  await page.getByRole('button', { name: 'Edit Prusament PLA · Galaxy Silver' }).click()
  const silver = page.getByRole('dialog', { name: 'Prusament PLA · Galaxy Silver' })
  await silver.getByRole('button', { name: 'Use this price for the other 2 colours' }).click()
  await expect(page.getByText('Updated 2 other colours')).toBeVisible()
  await silver.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Prusament PLA · Azure Blue' })).toContainText('€30.00/kg')
  // A new supply counts what is on hand as it is added.
  await page.getByRole('button', { name: 'Add supply' }).click()
  await page
    .getByRole('dialog', { name: 'Add supply' })
    .getByRole('button', { name: /^Custom supply/ })
    .click()
  await page.getByRole('dialog', { name: 'New supply' }).getByLabel('Name').fill('Box of nitrile gloves')
  const gloves = page.getByRole('dialog', { name: 'Box of nitrile gloves' })
  await choose(gloves.getByLabel('Measured in'), 'items')
  await gloves.getByLabel('Price (€ each)').fill('0.12')
  await gloves.getByLabel('On hand now (items)').fill('100')
  await gloves.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Box of nitrile gloves' })).toContainText('100 items')
  // A store with free shipping groups what to buy there, and says how far the order is from shipping free.
  await page.getByRole('button', { name: 'Add store' }).click()
  await page.getByRole('dialog', { name: 'New store' }).getByLabel('Name').fill('Bambu Lab EU')
  const store = page.getByRole('dialog', { name: 'Bambu Lab EU' })
  await store.getByLabel('Shipping (€)').fill('7')
  await store.getByLabel('Free shipping over (€)').fill('55')
  await store.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Bambu Lab EU' })).toContainText('Shipping €7.00 · free over €55.00')
  await page.getByRole('button', { name: 'Edit Bambu Lab EU' }).scrollIntoViewIfNeeded()
  await screenshot(page, 'stores')
  await page.getByRole('button', { name: 'Edit Box of nitrile gloves' }).click()
  const glovesStore = page.getByRole('dialog', { name: 'Box of nitrile gloves' })
  await glovesStore.getByLabel('Warn below (items)').fill('150')
  await choose(glovesStore.getByLabel('Bought from'), 'Bambu Lab EU')
  await glovesStore.getByRole('button', { name: 'Done' }).click()
  const storeOrder = page.getByRole('region', { name: 'Bambu Lab EU' })
  await expect(storeOrder).toContainText('Box of nitrile gloves')
  await expect(storeOrder).toContainText('Buy 50 items · €6.00')
  await expect(storeOrder).toContainText('€6.00 to buy · €7.00 shipping · €49.00 more ships free')
  await expect(storeOrder.getByRole('progressbar', { name: 'Towards free shipping from Bambu Lab EU' })).toBeVisible()
  await storeOrder.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-by-store')
  await page.setViewportSize({ width: 320, height: 800 })
  await storeOrder.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-by-store-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  // A usual order spreads the store's shipping over its prices, and its website links its order. Prices already there
  // were entered with shipping, so the first usual order takes its share out of them unless told not to.
  await page.getByRole('button', { name: 'Edit Bambu Lab EU' }).click()
  const storeDetails = page.getByRole('dialog', { name: 'Bambu Lab EU' })
  await storeDetails.getByLabel('Website').fill('https://eu.store.bambulab.com/')
  await storeDetails.getByLabel('Usual order (€)').fill('35')
  const takeOutShipping = storeDetails.getByRole('checkbox', { name: 'Take 20% shipping out of the price already here' })
  await expect(takeOutShipping).toBeChecked()
  await takeOutShipping.scrollIntoViewIfNeeded()
  await screenshot(page, 'store-dialog')
  await page.setViewportSize({ width: 320, height: 800 })
  await takeOutShipping.scrollIntoViewIfNeeded()
  await screenshot(page, 'store-dialog-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await storeDetails.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Bambu Lab EU' })).toContainText('adds 20% shipping to prices')
  await expect(storeOrder).toContainText('Buy 50 items · €5.00')
  await expect(storeOrder.getByRole('link', { name: 'Open Bambu Lab EU' })).toHaveAttribute('href', 'https://eu.store.bambulab.com/')
  // Short of free shipping, the order suggests what else tracked from the store would get it there.
  await page.getByRole('button', { name: 'Edit Prusament PLA · Lipstick Red' }).click()
  const red = page.getByRole('dialog', { name: 'Prusament PLA · Lipstick Red' })
  await choose(red.getByLabel('Bought from'), 'Bambu Lab EU')
  await expect(red.getByText('Bambu Lab EU adds 20% for shipping.')).toBeVisible()
  await red.getByRole('button', { name: 'Done' }).click()
  await expect(storeOrder).toContainText('To ship free, also add')
  await expect(storeOrder).toContainText('Prusament PLA · Lipstick Red')
  await expect(storeOrder).toContainText('€20.00 still short')
  // A store in its own currency prices what is bought there in it, and converts the order's total.
  await page.getByRole('button', { name: 'Add store' }).click()
  await page.getByRole('dialog', { name: 'New store' }).getByLabel('Name').fill('Prusa US')
  const usStore = page.getByRole('dialog', { name: 'Prusa US' })
  await choose(usStore.getByLabel('Currency'), 'USD · US Dollar')
  await usStore.getByLabel('1 USD in EUR').fill('0.9')
  await usStore.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Prusa US' })).toContainText('USD')
  await page.getByRole('button', { name: 'Edit Prusament PLA · Azure Blue' }).click()
  const blue = page.getByRole('dialog', { name: 'Prusament PLA · Azure Blue' })
  await choose(blue.getByLabel('Bought from'), 'Prusa US')
  // Its price keeps its value in the store's currency.
  await expect(blue.getByLabel('Price ($/kg)')).toHaveValue('33.33')
  await blue.getByLabel('Warn below (kg)').fill('2')
  await blue.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('button', { name: 'Edit Prusament PLA · Azure Blue' })).toContainText('$33.33/kg')
  const usOrder = page.getByRole('region', { name: 'Prusa US' })
  await expect(usOrder).toContainText('$33.33 to buy · ≈ €30.00')
  await storeOrder.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-top-up')
  await page.setViewportSize({ width: 320, height: 800 })
  await storeOrder.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-top-up-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  // A rate says what it converts into, so another workspace currency asks for a new one rather than reusing it.
  const workspaceCurrency = async (option: string) => {
    await page.getByLabel('Settings sections').getByRole('link', { name: 'Pricing' }).click()
    await page.getByRole('combobox', { name: 'Currency' }).click()
    await page.getByRole('option', { name: option }).click()
    await expect(autosaveStatus(page)).toHaveText('Saved')
    await page.getByLabel('Settings sections').getByRole('link', { name: 'Consumables' }).click()
  }
  await workspaceCurrency('GBP · British Pound')
  await expect(page.getByRole('button', { name: 'Edit Prusa US' })).toContainText('Needs a new exchange rate into GBP')
  await page.getByRole('button', { name: 'Edit Prusa US' }).scrollIntoViewIfNeeded()
  await screenshot(page, 'stores-needs-rate')
  await page.setViewportSize({ width: 320, height: 800 })
  await page.getByRole('button', { name: 'Edit Prusa US' }).scrollIntoViewIfNeeded()
  await screenshot(page, 'stores-needs-rate-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(usOrder).toContainText('Needs a new exchange rate')
  await usOrder.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-needs-rate')
  await page.setViewportSize({ width: 320, height: 800 })
  await usOrder.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-needs-rate-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole('button', { name: 'Edit Prusa US' }).click()
  const staleStore = page.getByRole('dialog', { name: 'Prusa US' })
  await expect(staleStore.getByLabel('1 USD in GBP')).toHaveValue('')
  await screenshot(page, 'store-dialog-needs-rate')
  await page.setViewportSize({ width: 320, height: 800 })
  await screenshot(page, 'store-dialog-needs-rate-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await staleStore.getByRole('button', { name: 'Done' }).click()
  // A store in what became the workspace currency needs no rate, and its picker says so.
  await workspaceCurrency('USD · US Dollar')
  await page.getByRole('button', { name: 'Edit Prusa US' }).click()
  await expect(page.getByRole('dialog', { name: 'Prusa US' }).getByLabel('Currency')).toContainText('Workspace currency (USD)')
  await page.getByRole('dialog', { name: 'Prusa US' }).getByRole('button', { name: 'Done' }).click()
  await workspaceCurrency('EUR · Euro')
  await expect(page.getByRole('button', { name: 'Edit Prusa US' })).not.toContainText('Needs a new exchange rate')
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Printers' }).click()
  await page.getByRole('button', { name: 'Add printer', exact: true }).click()
  await page.getByLabel('Search printers').fill('Elegoo Mars 3')
  await page.getByRole('button', { name: 'Add Elegoo Mars 3', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit Elegoo Mars 3' })).toBeVisible()
  await expect(page.locator('[data-slot="settings-page"]')).toHaveAttribute('data-saving', 'false')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Board' }).click()
  await upload(page, { name: 'start-on-printer', printType: 'Resin', buffer: boxStl('start-on-printer', 10, 10, 10) })
  await moveCard(page, 'start-on-printer', 'todo', 'up_next')
  await page
    .locator('[data-status="up_next"] .group\\/card')
    .filter({ has: requestCard(page, 'start-on-printer') })
    .getByRole('button', { name: /^Start printing/ })
    .click()
  const startOn = page.getByRole('menu', { name: 'Start printing' }).getByRole('group', { name: 'Start on' })
  await expect(startOn.getByRole('menuitem')).toHaveCount(2)
  await screenshot(page, 'start-on-printer-menu')
  await startOn.getByRole('menuitem', { name: /^Elegoo Mars 3/ }).click()
  // Starting on a chosen printer leaves nothing to ask, so its usage is recorded straight away with an undo.
  await expect(page.getByText('Usage recorded for 1 print.')).toBeVisible()
  await expect(
    page.locator('[data-status="in_progress"] [data-station]').filter({ has: requestCard(page, 'start-on-printer') }),
  ).toContainText('Elegoo Mars 3')
  await expect(page.getByText('Usage recorded for 1 print.')).toHaveCount(0)
  // Moved onto Printing without a printer, a print asks which one ran it.
  await upload(page, { name: 'step-usage', printType: 'Resin', buffer: boxStl('step-usage', 10, 10, 10) })
  await requestCard(page, 'step-usage').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move', exact: true }).click()
  const stepMove = page.getByRole('dialog', { name: 'Move copies' })
  await choose(stepMove.getByLabel('Destination'), 'Printing')
  await stepMove.getByRole('button', { name: 'Move', exact: true }).click()
  const stepSheet = page.getByRole('form', { name: 'What did you use?' })
  await expect(stepSheet).toContainText('1 print · 1 copy')
  await choose(stepSheet.getByLabel('Printer'), 'Elegoo Mars 3')
  await screenshot(page, 'step-usage-sheet')
  await stepSheet.getByRole('button', { name: 'Record' }).click()
  await expect(stepSheet).toHaveCount(0)
  await expect(page.getByText('Usage recorded for 1 print.')).toBeVisible()
  // Prints that shared a plate split what the slicer measured for each object, matched to them by model file name.
  await page.goto('/settings/printers')
  await page.getByRole('button', { name: 'Add printer', exact: true }).click()
  await page.getByLabel('Search printers').fill('Bambu Lab X1 Carbon')
  // A resin-only fleet narrows the catalogue to resin until asked for every printer.
  await page.getByRole('button', { name: 'Show all', exact: true }).click()
  await page.getByRole('button', { name: 'Add Bambu Lab X1 Carbon', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit Bambu Lab X1 Carbon' })).toBeVisible()
  await expect(page.locator('[data-slot="settings-page"]')).toHaveAttribute('data-saving', 'false')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Board' }).click()
  for (const name of ['plate-hull', 'plate-turret']) await upload(page, { name, printType: 'Filament', buffer: boxStl(name, 10, 10, 10) })
  // Selected prints go to one printer together, offered only printers of their print type.
  await selectRequestCards(page, ['plate-hull', 'plate-turret'], multipleSelectionModifier)
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Assign printer' }).click()
  await expect(page.getByRole('menuitem', { name: 'Elegoo Mars 3' })).toHaveCount(0)
  await screenshot(page, 'board-assign-printer-menu')
  await page.getByRole('menuitem', { name: 'Bambu Lab X1 Carbon' }).click()
  await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toHaveCount(0)
  // The right-click menu offers the same actions as the selection bar, assigning included.
  await requestCard(page, 'plate-hull').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Assign printer' }).hover()
  await expect(page.getByRole('menuitem', { name: 'Bambu Lab X1 Carbon' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Elegoo Mars 3' })).toHaveCount(0)
  await screenshot(page, 'board-card-context-menu')
  // Escape closes the printer submenu first, then the menu.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: 'Assign printer' })).toHaveCount(0)
  // An admin picks the filament a print is made in, and its card shows that filament's colour.
  await requestCard(page, 'plate-hull').click()
  const hullDialog = page.getByRole('dialog', { name: 'plate-hull' })
  await expect(hullDialog.getByRole('definition').filter({ hasText: 'Prusament PLA · Galaxy Silver (default)' })).toBeVisible()
  await hullDialog.getByRole('button', { name: 'Edit' }).click()
  const filamentChoice = hullDialog.getByRole('combobox', { name: 'Filament', exact: true })
  await expect(filamentChoice).toContainText('Prusament PLA · Galaxy Silver (default)')
  await filamentChoice.click()
  await expect(page.getByRole('option', { name: 'Prusament PLA · Lipstick Red', exact: true })).toBeVisible()
  await screenshotThemes(page, 'request-material-picker')
  // At phone width the long material names still fit the open list; resizing closes it, so it opens again.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('option', { name: 'Prusament PLA · Lipstick Red', exact: true })).toHaveCount(0)
  await filamentChoice.click()
  await expect(page.getByRole('option', { name: 'Prusament PLA · Lipstick Red', exact: true })).toBeInViewport()
  await screenshot(page, 'request-material-picker-narrow')
  await page.getByRole('option', { name: 'Prusament PLA · Lipstick Red', exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(filamentChoice).toContainText('Prusament PLA · Lipstick Red')
  await screenshotThemes(page, 'request-material-chosen')
  // A filament is no material for resin, so moving the print to a resin printer clears it, and so does changing the print type.
  const hullPrinter = hullDialog.getByRole('combobox', { name: 'Printer', exact: true })
  await choose(hullPrinter, 'Elegoo Mars 3')
  await choose(hullPrinter, 'Bambu Lab X1 Carbon')
  await expect(filamentChoice).toContainText('Prusament PLA · Galaxy Silver (default)')
  await choose(filamentChoice, 'Prusament PLA · Lipstick Red')
  const hullPrintType = hullDialog.getByRole('combobox', { name: 'Print type', exact: true })
  await choose(hullPrintType, 'Resin')
  await choose(hullPrintType, 'Filament')
  await expect(filamentChoice).toContainText('Prusament PLA · Galaxy Silver (default)')
  await choose(hullPrinter, 'Bambu Lab X1 Carbon')
  await choose(filamentChoice, 'Prusament PLA · Lipstick Red')
  await hullDialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(hullDialog).toBeHidden()
  await expect(requestCard(page, 'plate-hull').getByTitle('Made in Prusament PLA · Lipstick Red')).toBeVisible()
  await screenshotThemes(page, 'request-material-card')
  await requestCard(page, 'plate-hull').click()
  await expect(hullDialog.getByRole('definition').filter({ hasText: 'Prusament PLA · Lipstick Red' })).toBeVisible()
  await screenshotThemes(page, 'request-material-details')
  await page.keyboard.press('Escape')
  await expect(hullDialog).toBeHidden()
  await selectRequestCards(page, ['plate-hull', 'plate-turret'], multipleSelectionModifier)
  // Less frequent actions wait in More, so the bar stays the same size.
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible()
  await screenshot(page, 'board-selection-more-menu')
  // Starting a plate moves its prints to Printing on its printer together, and they wear the plate so it reads as one.
  await page.getByRole('menuitem', { name: 'Start a plate' }).click()
  const planPlate = page.getByRole('dialog', { name: 'Start a plate' })
  await expect(planPlate.getByLabel('Printer')).toContainText('Bambu Lab X1 Carbon')
  await screenshot(page, 'plate-start')
  await planPlate.getByRole('button', { name: 'Start on Bambu Lab X1 Carbon' }).click()
  await expect(page.getByText('Started plate #1 on Bambu Lab X1 Carbon.')).toBeVisible()
  const x1cStation = page.locator('[data-status="in_progress"] [data-station]').filter({ hasText: 'Bambu Lab X1 Carbon' })
  await expect(x1cStation.locator('[data-plate-badge="1"]')).toHaveCount(2)
  await screenshot(page, 'plate-running')
  // Downloads carry the request's tag, which the slicer keeps on every copy it makes, however the object is renamed.
  await requestCard(page, 'plate-turret').click()
  const turretDownload = page.waitForEvent('download')
  await page.getByRole('dialog', { name: 'plate-turret' }).getByRole('link', { name: 'Download model' }).click()
  const turretTag = /^SQ-\d+/.exec((await turretDownload).suggestedFilename())![0]
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'plate-turret' })).toHaveCount(0)
  await requestCard(page, 'plate-hull').click()
  await page.getByRole('button', { name: 'On plate #1' }).click()
  const plateDialog = page.getByRole('dialog', { name: 'Plate #1' })
  await plateDialog.getByRole('button', { name: 'Upload slicer file' }).click()
  await plateDialog.locator('[data-plate-file]').setInputFiles({
    name: 'plate.gcode.3mf',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(
      slicedPlateFile({
        objects: [
          { id: '1', name: 'plate-hull.stl_A', extrusionMm: 1000 },
          { id: '2', name: 'plate-hull.stl_B', extrusionMm: 400 },
          { id: '3', name: `${turretTag} Gun mount.stl_2`, extrusionMm: 600 },
        ],
        overheadMm: 100,
        predictionSeconds: 3_600,
      }),
    ),
  })
  await expect(plateDialog.locator('[data-plate-objects] li')).toHaveCount(3)
  await expect(plateDialog.getByRole('combobox', { name: `${turretTag} Gun mount.stl_2` })).toContainText('plate-turret')
  await expect(plateDialog.getByRole('combobox', { name: 'Material' })).toContainText('Prusament PLA · Galaxy Silver')
  await screenshot(page, 'plate-slicer-file')
  await plateDialog.getByRole('button', { name: 'Record usage' }).click()
  const platePrints = plateDialog.locator('[data-plate-prints]')
  await expect(platePrints.getByRole('row').filter({ hasText: 'plate-hull' })).toContainText('4.38 g')
  await expect(platePrints.getByRole('row').filter({ hasText: 'plate-turret' })).toContainText('1.88 g')
  await screenshot(page, 'plate-recorded')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // A plate's copy never moves on its own: moving one moves the whole plate.
  await x1cStation.getByRole('button', { name: 'Move plate to Finishing' }).click()
  await expect(page.getByText('Moved plate #1 to Finishing.')).toBeVisible()
  await expect(page.locator('[data-status="post_processing"] [data-plate-badge="1"]')).toHaveCount(2)
  await screenshot(page, 'plate-finishing')
  // A printer counts the print hours it ran against its lifespan, and keeps when it was bought.
  await page.goto('/settings/printers')
  const x1cRow = page.getByRole('button', { name: 'Edit Bambu Lab X1 Carbon' })
  await expect(x1cRow).toContainText('1 h')
  await x1cRow.click()
  const x1c = page.getByRole('dialog', { name: 'Bambu Lab X1 Carbon' })
  await x1c.getByLabel('Lifespan (print hours)').fill('0.5')
  await expect(x1c.getByText('Past its lifespan · 1 of 0.5 print hours run')).toBeVisible()
  await x1c.getByRole('button', { name: 'Purchase date' }).click()
  await page.locator('[data-slot="calendar"] button[data-day]:not([disabled])').filter({ hasText: /^1$/ }).first().click()
  await expect(x1c.getByText('Bought less than a month ago.')).toBeVisible()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'printer-lifetime')
  await x1c.getByRole('button', { name: 'Done' }).click()
  await expect(x1cRow).toContainText('Past its lifespan')
  await page.reload()
  await x1cRow.click()
  await expect(x1c.getByText('Bought less than a month ago.')).toBeVisible()
  await x1c.getByLabel('Lifespan (print hours)').fill('')
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await x1c.getByRole('button', { name: 'Done' }).click()
  // Spend only mentions charges once one is recorded, then counts it as earned when its print's usage is in.
  await page.goto('/calculator/spend')
  await expect(page.getByText('Total spent', { exact: true })).toBeVisible()
  await expect(page.getByText(/^No print with a charge finished/)).toHaveCount(0)
  await page.goto('/')
  await requestCard(page, 'plate-hull').click()
  const charged = page.getByLabel('Charged', { exact: true })
  await charged.fill('5')
  await charged.press('Enter')
  await page.goto('/calculator/spend')
  await expect(page.getByText('1 print with a charge finished')).toBeVisible()
  await expect(page.getByText('€5.00', { exact: true })).toBeVisible()
  await screenshot(page, 'spend-profit')
  await page.goto('/')
  await requestCard(page, 'plate-hull').click()
  await page.getByRole('button', { name: 'On plate #1' }).click()
  await plateDialog.getByRole('button', { name: 'Delete plate' }).click()
  await page.getByRole('alertdialog', { name: 'Delete plate' }).getByRole('button', { name: 'Delete plate' }).click()
  await expect(page.getByText('Plate deleted.')).toBeVisible()
  await page.keyboard.press('Escape')
  for (const name of ['start-on-printer', 'step-usage', 'plate-hull', 'plate-turret']) {
    await requestCard(page, name).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page
      .getByRole('alertdialog', { name: `Delete 1 copy of “${name}”?` })
      .getByRole('button', { name: 'Delete copy' })
      .click()
    await expect(requestCard(page, name)).toHaveCount(0)
  }
  // An API token reads the workspace from outside the app, shown once, and stops working once revoked.
  await page.goto('/settings/api')
  await page.getByRole('button', { name: 'New token' }).click()
  const tokenDialog = page.getByRole('dialog', { name: 'New API token' })
  await tokenDialog.getByLabel('Name').fill('Order form')
  await tokenDialog.getByRole('button', { name: 'Create token' }).click()
  const apiToken = (await page
    .getByRole('dialog', { name: 'Copy your token' })
    .getByText(/^stlq_api_/)
    .textContent())!
  await screenshot(page, 'api-token')
  await page.getByRole('dialog', { name: 'Copy your token' }).getByRole('button', { name: 'Done' }).click()
  const listPrinters = () => page.request.get('/api/v1/printers', { headers: { authorization: `Bearer ${apiToken}` } })
  const printersRead = await listPrinters()
  expect(printersRead.status()).toBe(200)
  expect(((await printersRead.json()) as { data: unknown[] }).data.length).toBeGreaterThan(0)
  await page.reload()
  await expect(page.getByText('Order form')).toBeVisible()
  await expect(page.getByText(/Last used/)).toBeVisible()
  await screenshot(page, 'api-tokens')
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Revoke “Order form”?' }).getByRole('button', { name: 'Revoke token' }).click()
  await expect(page.getByText('No tokens yet.')).toBeVisible()
  expect((await listPrinters()).status()).toBe(401)
  // Spoolman sends its spools with a write-only token, and a filament they match takes its stock from them.
  await page.goto('/settings/spoolman')
  await page.getByRole('button', { name: 'Create token' }).click()
  const spoolmanToken = (await page.getByText(/^stlq_spoolman_/).textContent())!
  await screenshot(page, 'spoolman-token')
  const spool = (id: number, filament: Record<string, unknown>, remaining_weight: number) => ({ id, remaining_weight, filament })
  const sentSpools = await page.request.post('/api/spoolman/spools', {
    headers: { authorization: `Bearer ${spoolmanToken}` },
    data: {
      spools: [
        spool(1, { id: 7, name: 'Galaxy Silver', material: 'PLA', external_id: 'prusament_pla_galaxysilver_1000_175_n' }, 640),
        spool(2, { id: 8, name: 'Red', material: 'PLA', color_hex: 'cc0000', vendor: { name: 'Generic' } }, 300),
      ],
    },
  })
  expect(sentSpools.status()).toBe(204)
  expect(
    (await page.request.post('/api/spoolman/spools', { headers: { authorization: 'Bearer stlq_spoolman_wrong' }, data: {} })).status(),
  ).toBe(401)
  await page.reload()
  await expect(page.getByRole('region', { name: 'Spoolman' })).toContainText('Receiving')
  await expect(page.getByRole('combobox', { name: 'What Galaxy Silver counts towards' })).toContainText(
    'Automatic · Prusament PLA · Galaxy Silver',
  )
  await choose(page.getByRole('combobox', { name: 'What Generic Red counts towards' }), 'Prusament PLA · Galaxy Silver')
  await expect(page.getByText('PLA · 1 spool · Chosen by hand')).toBeVisible()
  await screenshot(page, 'spoolman-filaments')
  // Bambuddy's webhook reports prints with the same token; one that finds no plate waits to be attached or marked personal.
  const sendPrint = (data: Record<string, unknown>, token = spoolmanToken) =>
    page.request.post('/api/bambuddy/events', { headers: { authorization: `Bearer ${token}` }, data })
  expect((await sendPrint({ event: 'test', title: 'Bambuddy Test', source: 'Bambuddy' })).status()).toBe(204)
  expect((await sendPrint({ event: 'print_complete', printer: 'P1S' }, 'stlq_spoolman_wrong')).status()).toBe(401)
  expect(
    (
      await sendPrint({
        event: 'print_complete',
        printer: 'P1S',
        filename: 'Benchy',
        duration: '1h 30m',
        filament_grams: '12.5',
        run_id: '41',
        archive_id: '9',
        source: 'Bambuddy',
      })
    ).status(),
  ).toBe(204)
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Bambuddy' }).click()
  await expect(page.getByRole('region', { name: 'Bambuddy' })).toContainText('Receiving')
  const unlinkedPrints = page.getByRole('list', { name: 'Unlinked prints' })
  await expect(unlinkedPrints).toContainText('Benchy')
  await expect(unlinkedPrints).toContainText('P1S · no printer here has this name · 1.5 h · 12.5 g')
  await screenshot(page, 'bambuddy-unlinked')
  await unlinkedPrints.getByRole('button', { name: 'Mark personal' }).click()
  await expect(page.getByText('Every print found its plate.')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Recent prints' })).toContainText('Personal')
  // A Shopify store signs each paid order with its app's client secret; the products it names wait for a model and material.
  const storeSecret = 'e2e-shopify-client-secret'
  const storeId = await seedStoreConnection('northside-prints.myshopify.com', storeSecret)
  const paidOrder = await fs.readFile(path.join(process.cwd(), 'src/adapters/stores/fixtures/shopify-orders-paid.json'))
  const sendOrder = (secret: string) =>
    page.request.post(`/api/stores/shopify/${storeId}`, {
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'orders/paid',
        'x-shopify-hmac-sha256': crypto.createHmac('sha256', secret).update(paidOrder).digest('base64'),
      },
      data: paidOrder,
    })
  expect((await sendOrder('not-the-client-secret')).status()).toBe(401)
  expect((await sendOrder(storeSecret)).status()).toBe(204)
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Online stores' }).click()
  await expect(page.getByRole('region', { name: 'northside-prints.myshopify.com' })).toContainText('Receiving')
  const storeProducts = page.getByRole('group', { name: 'Products' })
  const storeProduct = (title: string) => storeProducts.getByRole('listitem').filter({ hasText: title })
  await expect(storeProduct('Articulated Dragon')).toContainText('1 order · Not chosen yet')
  await screenshot(page, 'online-stores-products')
  await storeProduct('Articulated Dragon').getByRole('button', { name: 'Choose what Articulated Dragon prints as' }).click()
  const productDialog = page.getByRole('dialog', { name: 'What Articulated Dragon prints as' })
  await productDialog.getByRole('combobox', { name: 'Model' }).click()
  await productDialog.getByRole('combobox', { name: 'Model' }).press('ArrowDown')
  const modelOption = page.getByRole('option').first()
  const modelFile = (await modelOption.textContent())!.match(/\(([^)]+)\)/)![1]
  await modelOption.click()
  await productDialog.getByRole('combobox', { name: 'Material' }).click()
  const materialOption = page.getByRole('option').nth(1)
  const materialName = (await materialOption.textContent())!.trim()
  await materialOption.click()
  await expect(productDialog).toContainText('Saved')
  await screenshot(page, 'online-stores-product')
  await productDialog.getByRole('button', { name: 'Done' }).click()
  await storeProduct('Sticker pack').getByRole('button', { name: 'Choose what Sticker pack prints as' }).click()
  await page.getByRole('dialog', { name: 'What Sticker pack prints as' }).getByRole('switch', { name: 'Print this product' }).click()
  await page.getByRole('dialog', { name: 'What Sticker pack prints as' }).getByRole('button', { name: 'Done' }).click()
  await page.reload()
  await expect(storeProduct('Articulated Dragon')).toContainText(`${modelFile} · ${materialName}`)
  await expect(storeProduct('Sticker pack')).toContainText('Not printed')
  await expect(storeProduct('Planter')).toContainText('Not chosen yet')
  // A replayed delivery records nothing twice.
  expect((await sendOrder(storeSecret)).status()).toBe(204)
  await page.reload()
  await expect(storeProduct('Planter')).toContainText('1 order ·')
  // Only a myshopify.com address serves the Admin API, so a custom domain is refused before anything is sent.
  await page.getByRole('button', { name: 'Connect store' }).click()
  const connectStoreDialog = page.getByRole('dialog', { name: 'Connect a store' })
  await connectStoreDialog.getByLabel('Store address').fill('shop.example.com')
  await connectStoreDialog.getByLabel('Client ID').fill('client-id')
  await connectStoreDialog.getByLabel('Client secret').fill('client-secret')
  await expect(connectStoreDialog.getByRole('alert')).toHaveText(
    'Enter the store’s myshopify.com address; a custom domain doesn’t work here.',
  )
  await expect(connectStoreDialog.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled()
  // A WooCommerce site is reached by its REST API key, which it sends only over https.
  await connectStoreDialog.getByRole('button', { name: 'WooCommerce' }).click()
  await expect(connectStoreDialog.getByLabel('Admin API access token')).toHaveCount(0)
  // Nothing typed for Shopify carries over, so a Shopify secret is never sent to the site.
  await expect(connectStoreDialog.getByLabel('Consumer secret')).toHaveValue('')
  await expect(connectStoreDialog.getByText('Add a REST API key with Read/Write permissions in WooCommerce')).toBeVisible()
  await expect(connectStoreDialog.getByLabel('Site address')).toHaveAttribute('placeholder', 'https://shop.example.com')
  await expect(connectStoreDialog.getByText('Its https:// address, with any folder WordPress runs in')).toBeVisible()
  await expect(connectStoreDialog.getByText('WooCommerce shows it once, when you generate the key.')).toBeVisible()
  await connectStoreDialog.getByLabel('Site address').fill('http://shop.example.com')
  await connectStoreDialog.getByLabel('Consumer key').fill('ck_key')
  await expect(connectStoreDialog.getByRole('alert')).toHaveText(
    'Enter the site’s https:// address, with no query, #fragment or login in it; WooCommerce takes keys only over https.',
  )
  await expect(connectStoreDialog.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled()
  await screenshot(page, 'online-stores-connect-woocommerce')
  // A site that cannot be reached says what to check for WooCommerce, not for Shopify.
  await connectStoreDialog.getByLabel('Site address').fill('https://shop.invalid')
  await connectStoreDialog.getByLabel('Consumer secret').fill('cs_secret')
  await connectStoreDialog.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(connectStoreDialog.getByText('Check the address and key, and that the key has Read/Write permissions.')).toBeVisible()
  await expect(connectStoreDialog.getByText(/^the store refused the connection: .*shop\.invalid/)).toBeVisible()
  await connectStoreDialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('region', { name: 'northside-prints.myshopify.com' }).getByRole('button', { name: 'Disconnect' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByText('No stores connected yet.')).toBeVisible()
  expect((await sendOrder(storeSecret)).status()).toBe(401)
  // A WooCommerce site signs each order update with the secret STL Quest chose; only a paid one names its products.
  const wooSecret = 'e2e-woocommerce-webhook-secret'
  const wooId = await seedStoreConnection('https://shop.example.com', wooSecret, 'woocommerce')
  const wooOrder = JSON.parse(
    await fs.readFile(path.join(process.cwd(), 'src/adapters/stores/fixtures/woocommerce-order-updated.json'), 'utf8'),
  )
  const sendWooOrder = (status: string) => {
    const body = JSON.stringify({ ...wooOrder, status })
    return page.request.post(`/api/stores/woocommerce/${wooId}`, {
      headers: {
        'content-type': 'application/json',
        'x-wc-webhook-topic': 'order.updated',
        'x-wc-webhook-signature': crypto.createHmac('sha256', wooSecret).update(body).digest('base64'),
      },
      data: body,
    })
  }
  expect((await sendWooOrder('pending')).status()).toBe(204)
  await page.reload()
  await expect(page.getByRole('region', { name: 'https://shop.example.com' })).toContainText('Waiting')
  expect((await sendWooOrder('processing')).status()).toBe(204)
  await page.reload()
  await expect(page.getByRole('region', { name: 'https://shop.example.com' })).toContainText('Receiving')
  await expect(storeProduct('Cable Clip Set')).toContainText('1 order · Not chosen yet')
  await screenshot(page, 'online-stores-woocommerce')
  await page.getByRole('region', { name: 'https://shop.example.com' }).getByRole('button', { name: 'Disconnect' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByText('No stores connected yet.')).toBeVisible()
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Spoolman' }).click()
  await page.getByLabel('Settings sections').getByRole('link', { name: 'Consumables' }).click()
  await page.getByRole('button', { expanded: false }).filter({ hasText: '3 colours' }).click()
  await page.getByRole('button', { name: 'Edit Prusament PLA · Galaxy Silver' }).click()
  const spoolmanStock = page.getByRole('dialog', { name: 'Prusament PLA · Galaxy Silver' })
  await expect(spoolmanStock).toContainText('940 g on hand')
  await expect(spoolmanStock).toContainText('Managed by Spoolman · 2 spools')
  await expect(spoolmanStock.getByRole('button', { name: 'Add stock' })).toHaveCount(0)
  await screenshot(page, 'spoolman-managed-stock')
  await spoolmanStock.getByLabel('Warn below (kg)').fill('1')
  await spoolmanStock.getByRole('button', { name: 'Done' }).click()
  // A filament Spoolman manages is restocked in Spoolman, so what to buy offers no restock of its own.
  const unstocked = page.getByRole('region', { name: 'No store set' })
  await expect(unstocked).toContainText('Prusament PLA · Galaxy Silver')
  await expect(unstocked).toContainText('Managed by Spoolman')
  await expect(unstocked.getByRole('button', { name: 'Add stock of Prusament PLA · Galaxy Silver' })).toHaveCount(0)
  await unstocked.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-spoolman')
  await page.setViewportSize({ width: 320, height: 800 })
  await unstocked.scrollIntoViewIfNeeded()
  await screenshot(page, 'shopping-list-spoolman-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  // A pasted order confirmation restocks what it lists; a filament Spoolman manages is added there instead.
  await restockFromOrder(page)
  const jadeRow = page.locator('[data-order-lines] li').filter({ hasText: '10100' })
  await expect(jadeRow.getByRole('combobox')).toContainText('Add to your list')
  await screenshot(page, 'order-restock-review')
  await page.getByRole('dialog', { name: 'Restock from an order' }).getByRole('button', { name: 'Restock 1' }).click()
  await expect(page.getByText('Restocked 1 material')).toBeVisible()
  // A German store's email names the colour in German, and its code still finds the filament.
  await restockFromOrder(page, 'Jade-Weiß (10100) / Filament mit Spule / 1 kg')
  await expect(jadeRow).toContainText('PLA Basic · Jade-Weiß')
  await expect(jadeRow.getByRole('combobox')).toContainText('Bambu Lab PLA Basic · Jade White')
  await screenshot(page, 'order-restock-german')
  await page.keyboard.press('Escape')
  // A Formlabs order lists resin by its volume, offers its exact catalogue revision, and leaves out the resin tank.
  await restockFromOrder(page, '', [
    'Formlabs.com Store',
    'Grey Resin V5 × 2',
    '1 L - Form 4',
    '€239.58',
    'Form 4 Resin Tank × 1',
    '€143.99',
    'Total',
    '€383.57 EUR',
  ])
  const resinRow = page.locator('[data-order-lines] li')
  await expect(resinRow).toHaveCount(1)
  await expect(resinRow).toContainText('2 × 1 L')
  await expect(resinRow.getByRole('combobox')).toContainText('Add to your list')
  await screenshot(page, 'order-restock-resin')
  // Confirming adds the catalogue resin to the library, priced per litre from the order, with the litres it bought.
  await page.getByRole('dialog', { name: 'Restock from an order' }).getByRole('button', { name: 'Restock 1' }).click()
  await expect(page.getByText('Restocked 1 material')).toBeVisible()
  await page.getByRole('button', { name: 'Edit Formlabs Grey V5' }).click()
  const greyResin = page.getByRole('dialog', { name: 'Formlabs Grey V5' })
  const greyStock = greyResin.getByText('2 L on hand')
  await expect(greyStock).toBeVisible()
  await greyStock.scrollIntoViewIfNeeded()
  await screenshot(page, 'order-restock-resin-restocked')
  await greyResin.getByRole('button', { name: 'Done' }).click()
  const jadeSpool = await page.request.post('/api/spoolman/spools', {
    headers: { authorization: `Bearer ${spoolmanToken}` },
    data: {
      type: 'added',
      resource: 'spool',
      payload: spool(3, { id: 9, name: 'Jade White', material: 'PLA', external_id: 'bambulab_pla_jadewhite_1000_175_n' }, 1_000),
    },
  })
  expect(jadeSpool.status()).toBe(204)
  // A filament Spoolman manages is queued as spools for the bridge, which collects them with its token and reports back.
  await restockFromOrder(page, 'Blanc de jade (10100) / Filament avec bobine / 1 kg')
  await expect(jadeRow).toContainText('Managed by Spoolman, so the bridge adds its spools there and the stock follows.')
  await expect(jadeRow.getByRole('combobox')).toContainText('Add 1 spool in Spoolman')
  await screenshot(page, 'order-restock-spoolman')
  await page.getByRole('dialog', { name: 'Restock from an order' }).getByRole('button', { name: 'Restock 1' }).click()
  await expect(page.getByText('1 spool waiting for the Spoolman bridge')).toBeVisible()
  const bridge = { authorization: `Bearer ${spoolmanToken}` }
  expect((await page.request.get('/api/spoolman/restocks', { headers: { authorization: 'Bearer stlq_spoolman_wrong' } })).status()).toBe(
    401,
  )
  const { restocks } = (await (await page.request.get('/api/spoolman/restocks', { headers: bridge })).json()) as {
    restocks: { id: string; filament_id: number; initial_weight: number; comment: string }[]
  }
  expect(restocks.map(({ filament_id, initial_weight }) => ({ filament_id, initial_weight }))).toEqual([
    { filament_id: 9, initial_weight: 1_000 },
  ])
  await page.goto('/settings/spoolman')
  const spoolsToAdd = page.getByRole('group', { name: 'Spools to add' })
  await expect(spoolsToAdd).toContainText('Waiting for the bridge')
  expect(
    (
      await page.request.post('/api/spoolman/restocks', { headers: bridge, data: { id: restocks[0].id, error: 'Spoolman is busy' } })
    ).status(),
  ).toBe(204)
  // The page may not have subscribed to realtime yet when the bridge reports straight after it loads.
  await page.reload()
  await expect(spoolsToAdd).toContainText('Spoolman refused it: Spoolman is busy')
  await spoolsToAdd.scrollIntoViewIfNeeded()
  await screenshot(page, 'spoolman-restock-failed')
  await page.setViewportSize({ width: 320, height: 800 })
  await spoolsToAdd.scrollIntoViewIfNeeded()
  await screenshot(page, 'spoolman-restock-failed-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await spoolsToAdd.getByRole('button', { name: 'Try again' }).click()
  await expect(spoolsToAdd).toContainText('Waiting for the bridge')
  expect((await page.request.post('/api/spoolman/restocks', { headers: bridge, data: { id: restocks[0].id, spool_id: 4 } })).status()).toBe(
    204,
  )
  await expect(spoolsToAdd).toContainText('Added to Spoolman as spool #4')
  await spoolsToAdd.scrollIntoViewIfNeeded()
  await screenshot(page, 'spoolman-restocks')
  await page.setViewportSize({ width: 320, height: 800 })
  await spoolsToAdd.scrollIntoViewIfNeeded()
  await screenshot(page, 'spoolman-restocks-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  // The bridge sends what a Bambuddy print charged to each Spoolman spool, by the run its end event named.
  const spoolUsage = (run_id: string) =>
    page.request.post('/api/bambuddy/usage', {
      headers: { authorization: `Bearer ${spoolmanToken}` },
      data: { run_id, spools: [{ spool_id: 1, grams: 12.5 }] },
    })
  expect((await spoolUsage('41')).status()).toBe(204)
  expect((await spoolUsage('999')).status()).toBe(404)
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await page.getByRole('alertdialog', { name: 'Disconnect Spoolman?' }).getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByRole('region', { name: 'Spoolman' })).toContainText('Not connected')
  expect(
    (
      await page.request.post('/api/spoolman/spools', { headers: { authorization: `Bearer ${spoolmanToken}` }, data: { spools: [] } })
    ).status(),
  ).toBe(401)
  await page.goto('/settings/printers')
  await page.getByRole('button', { name: 'Edit Elegoo Mars 3' }).click()
  // A wear part is added from the printer itself, without leaving for Consumables.
  const marsDialog = page.getByRole('dialog', { name: 'Elegoo Mars 3' })
  await marsDialog.getByRole('button', { name: 'Add part' }).click()
  const customPart = page.getByRole('button', { name: /^Custom part/ })
  if (await customPart.isVisible()) await customPart.click()
  const partDialog = page.getByRole('dialog').last()
  await partDialog.getByLabel('Name').fill('Release film')
  await partDialog.getByLabel(/^Price per part/).fill('20')
  await partDialog.getByLabel('Lifespan', { exact: true }).fill('30')
  await partDialog.getByRole('button', { name: 'Done' }).click()
  await expect(marsDialog.getByRole('button', { name: 'Edit Release film' })).toBeVisible()
  await marsDialog.getByRole('button', { name: 'Archive', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Archive “Elegoo Mars 3”?' }).getByRole('button', { name: 'Archive printer' }).click()
  await expect(page.getByText('Archived printers', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Edit Bambu Lab X1 Carbon' }).click()
  await page.getByRole('dialog', { name: 'Bambu Lab X1 Carbon' }).getByRole('button', { name: 'Archive', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Archive “Bambu Lab X1 Carbon”?' }).getByRole('button', { name: 'Archive printer' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  // An archived printer can be deleted for good once its confirmation says what still names it; spend keeps its name.
  await page.getByRole('button', { name: 'Delete Elegoo Mars 3' }).click()
  const deleteMars = page.getByRole('alertdialog', { name: 'Delete Elegoo Mars 3?' })
  await expect(deleteMars.getByText(/^\d+ usage records? keeps? (its|their) cost but no longer link to it$/)).toBeVisible()
  await screenshot(page, 'delete-archived-printer')
  await page.setViewportSize({ width: 320, height: 800 })
  await expectWithinViewportWidth(page, deleteMars.getByRole('button', { name: 'Delete', exact: true }))
  await screenshot(page, 'delete-archived-printer-320')
  await page.setViewportSize({ width: 1280, height: 720 })
  await deleteMars.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('Elegoo Mars 3 deleted.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete Elegoo Mars 3' })).toHaveCount(0)
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expectWithinViewportWidth(page, page.getByRole('button', { name: 'Delete Bambu Lab X1 Carbon' }))
    await screenshot(page, `archived-printers-delete-${width}`)
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/calculator/spend')
  await expect(page.getByRole('row').filter({ hasText: 'Elegoo Mars 3' })).toContainText('Printer time · Deleted')
  await screenshot(page, 'spend-deleted-printer')
  await page.goto('/settings/board')
  await page.getByRole('switch', { name: 'Track usage and stock' }).click()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  // A settings page opened directly arrives with its data instead of fetching it once the page starts.
  const equipmentDocument = await (await page.request.get('/settings/equipment')).text()
  expect(equipmentDocument).toMatch(/No equipment yet|Find equipment/)
  expect(equipmentDocument).not.toContain('Loading equipment…')

  // Phones swap the settings sidebar for one picker that names the current group and page.
  await page.setViewportSize({ width: 320, height: 800 })
  const sectionPicker = page.getByRole('button', { name: 'Choose a settings section' })
  await expect(sectionPicker).toContainText('General')
  await sectionPicker.click()
  await page.getByRole('link', { name: 'Email', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/email$/)
  await expect(page.getByRole('heading', { name: 'Email', level: 1 })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 720 })

  await page.goto('/settings/email')
  const emailPreview = page.frameLocator('iframe[title="Print-ready email preview"]')
  await expect(emailPreview.getByText('Bracket (2 copies)')).toBeVisible()
  await page.getByLabel('Logo image').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'),
  })
  await expect(page.getByRole('button', { name: 'Replace logo' })).toBeVisible()
  await expect(emailPreview.locator('img[src^="data:image/png"]')).toHaveCount(1)
  await screenshot(page, 'email-settings')
  await page.reload()
  await expect(page.getByRole('img', { name: 'Current logo' })).toBeVisible()
  await page.getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByRole('button', { name: 'Upload logo' })).toBeVisible()
  await page.getByLabel('Sender name').fill('Print lab')
  await page.getByLabel('Reply-to address').fill('shop@example.com')
  await expect(page.getByText('From: Print lab. Replies go to shop@example.com.')).toBeVisible()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'email-sender-settings')
  await page.reload()
  await expect(page.getByLabel('Reply-to address')).toHaveValue('shop@example.com')
  const mailServer = page.locator('[data-slot="settings-section"]').filter({ hasText: 'Mail server' })
  await expect(mailServer.getByText('Not set up')).toBeVisible()
  await mailServer.getByRole('button', { name: 'Connect' }).click()
  const workspaceSmtp = page.getByRole('dialog', { name: 'Configure SMTP' })
  await workspaceSmtp.getByLabel('From address').fill('prints@example.com')
  await workspaceSmtp.getByLabel('Host').fill('127.0.0.1')
  await workspaceSmtp.getByLabel('Port').fill('9')
  await workspaceSmtp.getByRole('button', { name: 'Verify and save' }).click()
  await expect(workspaceSmtp.getByText('SMTP was not saved')).toBeVisible()
  await screenshot(page, 'workspace-smtp-failure')
  await workspaceSmtp.getByRole('button', { name: 'Cancel' }).click()
  await page.reload()
  await expect(mailServer.getByText('Not set up')).toBeVisible()
  await expect(page.getByText('Connect your own mail server to write your own email templates.')).toBeVisible()
  await expect(page.getByLabel('HTML')).toHaveCount(0)
  await page.goto('/')
  // Freshly Ready prints stay on the board: the immediate sweep only archives prints Ready longer than the delay.
  await expect(page.locator('[data-status="done"] button.card').filter({ hasText: 'archive-me' })).toBeVisible()

  const queueCleanupNames = [
    'oversized-model',
    'split-delete',
    'bulk-move-single-c',
    'bulk-move-single-b',
    'bulk-move-single-a',
    'first-model',
  ]
  await requestCard(page, queueCleanupNames[0]).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Select' }).click()
  for (const name of queueCleanupNames.slice(1)) {
    await requestCard(page, name).click({ modifiers: [multipleSelectionModifier] })
  }
  const selectedQueueCards = page.locator('[data-status="todo"] button.card[aria-pressed="true"]')
  await expect(selectedQueueCards).not.toHaveCount(0)
  await selectedQueueCards.first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const queueCleanup = page.getByRole('alertdialog', { name: /Delete \d+ selected cards\?/ })
  await queueCleanup.getByRole('button', { name: 'Delete copies' }).click()
  await expect(page.locator('[data-status="todo"] button.card')).toHaveCount(0)

  // No workspace here uses included storage, so there is no allowance to report.
  await expect(page.getByRole('button', { name: /storage available/ })).toHaveCount(0)

  await page.getByRole('button', { name: 'Open account menu' }).click()
  await expect(page.getByRole('button', { name: 'Create workspace' })).toBeVisible()
  await screenshot(page, 'account-menu-super-admin')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  const createWorkspace = page.getByRole('dialog', { name: 'Create workspace' })
  // Plan allowances are a hosted concept, so a self-hosted install must not mention them.
  await expect(createWorkspace.getByText('plan allowance')).toHaveCount(0)
  await createWorkspace.getByLabel('Workspace name').fill('Second workshop')
  await createWorkspace.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page.getByRole('heading', { name: 'Choose where your models live' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use this folder' })).toBeVisible()
  await expect(page.getByText('Setting up Second workshop')).toBeVisible()
  await expect(page.getByText('Step 1 of 2')).toBeVisible()
  await screenshot(page, 'workspace-storage-setup')

  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await page.goto('/?error=signup_disabled&error_description=private-provider-details')
  await expect(page.getByRole('alert')).toContainText('Could not complete sign-in. Try again or contact your administrator.')
  await expect(page.getByRole('alert').locator('pre code')).toHaveText('signup_disabled')
  await expect(page.getByText('private-provider-details', { exact: true })).toHaveCount(0)

  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()

  await page.goto('/?signup=true')
  await expect(page.getByRole('heading', { name: 'Create account' })).toBeVisible()
  await screenshot(page, 'create-account-link')
})

test('health and protected routes expose security and correlation headers', async ({ request, baseURL }) => {
  const root = await request.get('/')
  expect(root.headers()['content-security-policy']).toContain("default-src 'self'")
  expect(root.headers()['x-content-type-options']).toBe('nosniff')
  expect(root.headers()['x-frame-options']).toBe('DENY')
  expect(await root.text()).toContain('<meta name="robots" content="noindex, nofollow"/>')
  const health = await request.get('/api/health', { headers: { 'x-request-id': 'e2e-health' } })
  expect(health.ok()).toBeTruthy()
  expect(health.headers()['x-request-id']).toBe('e2e-health')
  expect(health.headers()['x-robots-tag']).toBe('noindex, nofollow')
  expect((await request.get('/api/files/missing')).status()).toBe(401)
  expect((await request.get('/api/files/batch?id=first&id=second')).status()).toBe(401)
  expect((await request.post('/api/realtime/token')).status()).toBe(403)
  expect((await request.post('/api/realtime/token', { headers: { origin: new URL(baseURL!).origin }, data: {} })).status()).toBe(401)
  expect((await request.get('/%E0')).status()).toBe(400)
  expect((await request.get('/api/health')).ok()).toBeTruthy()
})

test('serves every stylesheet referenced by the rendered document', async ({ request }) => {
  const root = await request.get('/')
  const stylesheets = [...(await root.text()).matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((match) => match[1])
  const responses = await Promise.all(stylesheets.map((stylesheet) => request.get(stylesheet)))

  expect(responses.map((response) => response.status())).toEqual(stylesheets.map(() => 200))
})

test('super admin routes redirect unauthenticated users', async ({ page }) => {
  await page.goto('/admin/integrations')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: /^(Set up STL Quest|Sign in)$/ })).toBeVisible()
})

async function upload(
  page: Page,
  values: { name: string; printType: 'Resin' | 'Filament'; buffer: Buffer; quantity?: number; format?: 'stl' | 'obj' },
) {
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a print' })
  await dialog.getByRole('button', { name: 'Upload files' }).click()
  await dialog.locator('input[type=file]').setInputFiles({
    name: `${values.name}.${values.format ?? 'stl'}`,
    mimeType: values.format === 'obj' ? 'model/obj' : 'model/stl',
    buffer: values.buffer,
  })
  await dialog.getByLabel('Name').fill(values.name)
  const printType = dialog.getByLabel(`Print type for ${values.name}`)
  if (await printType.count()) await choose(printType, values.printType)
  if (values.quantity) await dialog.getByLabel('Copies').fill(String(values.quantity))
  await dialog.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(requestCard(page, values.name)).toBeVisible({ timeout: 30_000 })
}

function autosaveStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: /Sav/ })
}

function requestCard(page: Page, name: string) {
  return page.locator('button.card').filter({ hasText: name })
}

async function selectRequestCards(page: Page, names: string[], modifier: 'Meta' | 'Control') {
  await expect
    .poll(async () => {
      for (const name of names) {
        const card = requestCard(page, name)
        if ((await card.getAttribute('aria-pressed')) !== 'true') await card.click({ modifiers: [modifier] })
      }
      return Promise.all(names.map((name) => requestCard(page, name).getAttribute('aria-pressed')))
    })
    .toEqual(names.map(() => 'true'))
}

/** Tags render as hover-only colour dots rather than visible text, so presence is checked via the dot's data attribute. */
function requestCardTag(card: Locator, tagPath: string) {
  return card.locator(`[data-tag-dot^="${tagPath}"]`)
}

/**
 * Opens the order restock dialog and reads a made-up order: by default a Bambu Lab order for one spool of PLA Basic in
 * Jade White, in the variant's language.
 */
async function restockFromOrder(
  page: Page,
  variant = 'Jade White (10100) / Filament with spool / 1 kg',
  pasted = ['Bambu Lab EU Store', 'Order summary', 'PLA Basic × 1', variant, '€19.99', 'Total', '€19.99 EUR'],
) {
  await page.goto('/settings/consumables')
  await page.getByRole('button', { name: 'Restock from an order' }).click()
  const dialog = page.getByRole('dialog', { name: 'Restock from an order' })
  await dialog.getByLabel('Order confirmation email').fill(pasted.join('\n'))
  await dialog.getByRole('button', { name: 'Read order' }).click()
  await expect(dialog.locator('[data-order-lines]')).toBeVisible()
}

async function choose(select: Locator, option: string) {
  await select.click()
  await select.page().getByRole('option', { name: option, exact: true }).click()
  await expect(select).toContainText(option)
}

async function expectPopoverWithinViewport(page: Page, popover: Locator) {
  await expect(popover).toBeVisible()
  const box = await popover.boundingBox()
  const viewport = page.viewportSize()
  expect(box).not.toBeNull()
  expect(viewport).not.toBeNull()
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height)
}

function documentHeight(page: Page) {
  return page.evaluate(() => document.documentElement.scrollHeight)
}

async function moveCard(page: Page, name: string, from: string, to: string) {
  await dragCard(page, name, from, to)
  const moveDialog = page.getByRole('dialog', { name: 'Move copies' })
  if (await moveDialog.isVisible()) await moveDialog.getByRole('button', { name: 'Move', exact: true }).click()
}

async function dragCard(page: Page, name: string, from: string, to: string, split = false) {
  const card = page.locator(`[data-status="${from}"] .card`).filter({ hasText: name })
  const target = page.locator(`[data-status="${to}"] .column-body`)
  const targetBox = await target.boundingBox()
  expect(targetBox).not.toBeNull()
  if (split) await page.keyboard.down('Alt')
  try {
    await card.dragTo(target, {
      sourcePosition: { x: 32, y: 32 },
      targetPosition: { x: targetBox!.width / 2, y: 40 },
    })
  } finally {
    if (split) await page.keyboard.up('Alt')
  }
}

async function dragTag(page: Page, name: string, tagPath: string, from: string, to: string) {
  const card = page.locator(`[data-status="${from}"] .card`).filter({ hasText: name })
  const tag = requestCardTag(card, tagPath)
  const target = page.locator(`[data-status="${to}"] .column-body`)
  await tag.hover()
  await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText(`Select all from ${tagPath}`)
  const targetBox = await target.boundingBox()
  expect(targetBox).not.toBeNull()
  await tag.dragTo(target, { targetPosition: { x: targetBox!.width / 2, y: 40 } })
}

async function dragCardOntoCard(page: Page, name: string, from: string, to: string) {
  const card = page.locator(`[data-status="${from}"] .card`).filter({ hasText: name })
  const target = page.locator(`[data-status="${to}"] .card`).filter({ hasText: name })
  const targetBox = await target.boundingBox()
  expect(targetBox).not.toBeNull()
  await card.dragTo(target, {
    sourcePosition: { x: 32, y: 32 },
    targetPosition: { x: targetBox!.width / 2, y: targetBox!.height / 2 },
  })
}

async function dragOnto(source: Locator, target: Locator, duringDrag?: () => Promise<void>, targetY = 0.5, split = false) {
  await expect(source).toBeVisible()
  await expect(target).toBeVisible()
  let sourceBox = await source.boundingBox()
  let targetBox = await target.boundingBox()
  await expect
    .poll(async () => {
      const boxes = await Promise.all([source.boundingBox(), target.boundingBox()])
      sourceBox = boxes[0]
      targetBox = boxes[1]
      return Boolean(sourceBox && targetBox)
    })
    .toBe(true)
  expect(sourceBox).not.toBeNull()
  expect(targetBox).not.toBeNull()
  if (split) await source.page().keyboard.down('Alt')
  const mouse = source.page().mouse
  await mouse.move(sourceBox!.x + 32, sourceBox!.y + 32)
  await mouse.down()
  try {
    await mouse.move(sourceBox!.x + 40, sourceBox!.y + 40, { steps: 2 })
    await duringDrag?.()
    const targetPosition = { x: targetBox!.x + targetBox!.width / 2, y: targetBox!.y + targetBox!.height * targetY }
    await mouse.move(targetPosition.x, targetPosition.y, { steps: 12 })
    await mouse.move(targetPosition.x, targetPosition.y)
  } finally {
    await mouse.up()
    if (split) await source.page().keyboard.up('Alt')
  }
}

/**
 * Simulates a browser file drag. The transfer is parked on `window` between the two calls because a
 * DataTransfer cannot cross the page boundary, and the drag has to stay open long enough to inspect
 * the overlay it triggers.
 */
async function startFileDrag(target: Locator, fileName: string, contents: string) {
  await target.evaluate(
    (element, file) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([file.contents], file.fileName, { type: 'model/stl' }))
      ;(window as unknown as { fileDrag: DataTransfer }).fileDrag = transfer
      for (const type of ['dragenter', 'dragover']) {
        element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
      }
    },
    { fileName, contents },
  )
}

async function dropDraggedFile(target: Locator) {
  await target.evaluate((element) => {
    const transfer = (window as unknown as { fileDrag: DataTransfer }).fileDrag
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
}

async function scrollToBottom(dialog: Locator) {
  await dialog
    .locator('.overflow-y-auto')
    .first()
    .evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
  await dialog.page().waitForTimeout(200)
}

async function longPress(card: Locator) {
  const box = await card.boundingBox()
  expect(box).not.toBeNull()
  const point = { clientX: box!.x + 20, clientY: box!.y + 20, pointerType: 'touch', pointerId: 1, isPrimary: true }
  await card.dispatchEvent('pointerdown', point)
  await card.page().waitForTimeout(550)
  await card.dispatchEvent('contextmenu', point)
  await card.dispatchEvent('pointerup', point)
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  await page.screenshot({ path: path.join(screenshots, `${name}.png`), fullPage: true })
}

/**
 * Connects a store the way the connect dialog stores one, without reaching the store: its credentials encrypted with the
 * deployment's key and no webhook to remove on disconnect. `secret` is what the store signs its orders with.
 */
async function seedStoreConnection(shop: string, secret: string, provider: 'shopify' | 'woocommerce' = 'shopify') {
  const id = crypto.randomUUID()
  const stored =
    provider === 'shopify'
      ? { clientId: 'e2e-client-id', clientSecret: secret }
      : { consumerKey: 'ck_e2e', consumerSecret: 'cs_e2e', webhookSecret: secret }
  const script = [
    "const crypto=require('node:crypto');const fs=require('node:fs');const path=require('node:path');const {DatabaseSync}=require('node:sqlite')",
    'const [dataDir,id,shop,stored,provider]=process.argv.slice(1)',
    "const keyFile=path.join(dataDir,'integration-secrets.key')",
    'const configured=process.env.INTEGRATIONS_ENCRYPTION_KEY?.trim()',
    "if(!configured&&!fs.existsSync(keyFile))fs.writeFileSync(keyFile,crypto.randomBytes(32),{mode:0o600,flag:'wx'})",
    "const key=configured?Buffer.from(configured,'base64url'):fs.readFileSync(keyFile)",
    "const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',key,iv)",
    "const ciphertext=Buffer.concat([cipher.update(stored,'utf8'),cipher.final()])",
    "const credentials=JSON.stringify({version:1,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')})",
    "const db=new DatabaseSync(path.join(dataDir,'stlquest.sqlite'));db.exec('PRAGMA busy_timeout=5000')",
    "const workspaces=db.prepare('SELECT id FROM organization').all();if(workspaces.length!==1)throw new Error('expected one workspace')",
    "db.prepare('INSERT INTO store_connections (workspace_id,id,provider,shop,credentials_json,created_at) VALUES (?,?,?,?,?,?)').run(workspaces[0].id,id,provider,shop,credentials,Date.now())",
  ].join(';')
  const args = ['-e', script, path.join(e2eDataRoot, 'data'), id, shop, JSON.stringify(stored), provider]
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) await execFileAsync('node', args)
  else await execFileAsync('docker', ['exec', e2eContainer('main'), 'node', ...args])
  return id
}

/** The light screenshot, then the same state in the dark theme the journey runs in. */
async function screenshotThemes(page: Page, name: string) {
  if (!captureScreenshots) return
  await page.emulateMedia({ colorScheme: 'light' })
  await screenshot(page, name)
  await page.emulateMedia({ colorScheme: 'dark' })
  await screenshot(page, `${name}-dark`)
}

async function writeStoredModel(modelPath: string, contents: Buffer) {
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) {
    await fs.mkdir(path.dirname(modelPath), { recursive: true })
    await fs.writeFile(modelPath, contents)
    return
  }
  await execFileAsync('docker', [
    'exec',
    e2eContainer('main'),
    'node',
    '-e',
    "const fs=require('node:fs');const path=require('node:path');fs.mkdirSync(path.dirname(process.argv[1]),{recursive:true});fs.writeFileSync(process.argv[1],Buffer.from(process.argv[2],'base64'))",
    modelPath,
    contents.toString('base64'),
  ])
}

async function findWorkspaceStorageRoot(storageRoot: string) {
  const entries = await fs.readdir(storageRoot, { withFileTypes: true })
  const workspace = entries.find((entry) => entry.isDirectory() && /^[a-f0-9-]{36}$/i.test(entry.name))
  if (!workspace) throw new Error(`no workspace storage found under ${storageRoot}`)
  return path.join(storageRoot, workspace.name)
}

async function removeStoredModel(modelPath: string) {
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) {
    await fs.rm(modelPath, { force: true })
    return
  }
  await execFileAsync('docker', [
    'exec',
    e2eContainer('main'),
    'node',
    '-e',
    "require('node:fs').rmSync(process.argv[1],{force:true})",
    modelPath,
  ])
}

async function expectDialogButtonClickSurvivesScrollbar(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Configure SMTP' })
  const scrollArea = dialog.locator('.overflow-y-auto')
  const cancelButton = dialog.getByRole('button', { name: 'Cancel' })
  await scrollArea.evaluate((element) => element.setAttribute('data-e2e-scrollbar', ''))
  await page.addStyleTag({
    content: '[data-e2e-scrollbar]::-webkit-scrollbar { width: 24px; }',
  })
  await expect.poll(() => scrollArea.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true)
  await scrollArea.evaluate((element) => {
    element.style.height = `${element.clientHeight}px`
    element.style.flex = 'none'
  })
  await cancelButton.evaluate((element) => {
    element.dataset.clickReceived = 'false'
    element.addEventListener(
      'click',
      (event) => {
        element.dataset.clickReceived = 'true'
        event.preventDefault()
        event.stopPropagation()
      },
      { once: true },
    )
    element.addEventListener(
      'pointerdown',
      () => {
        const spacer = document.createElement('div')
        spacer.dataset.e2eScrollbarSpacer = ''
        spacer.style.height = '1000px'
        spacer.style.flexShrink = '0'
        element.closest('[role="dialog"]')?.querySelector('.overflow-y-auto')?.append(spacer)
      },
      { once: true },
    )
  })
  const buttonBox = await cancelButton.boundingBox()
  expect(buttonBox).not.toBeNull()
  await page.mouse.move(buttonBox!.x + buttonBox!.width - 2, buttonBox!.y + buttonBox!.height / 2)
  await page.mouse.down()
  await expect.poll(() => scrollArea.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await screenshot(page, 'smtp-scrollbar-click')
  await page.mouse.up()
  await expect(cancelButton).toHaveAttribute('data-click-received', 'true')
  await dialog.locator('[data-e2e-scrollbar-spacer]').evaluate((element) => element.remove())
}

async function optimizePageForE2E(page: Page) {
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent = `
        [data-sonner-toaster] { pointer-events: none !important; }
        *, *::before, *::after {
          animation-delay: 0s !important;
          animation-duration: 0s !important;
          scroll-behavior: auto !important;
          transition-delay: 0s !important;
          transition-duration: 0s !important;
        }
      `
      document.head.append(style)
    })
  })
}
