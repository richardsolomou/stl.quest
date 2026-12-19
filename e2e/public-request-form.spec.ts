import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'

test('a signed-out visitor measures a model on the public form and sees the workspace estimate', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)

  // The form quotes from saved rates only, so the workspace prices its work first.
  await page.goto('/settings/pricing')
  await page.getByLabel(/^Labour \(/).fill('18')
  await expect(autosaveStatus(page)).toHaveText('Saved')

  // Settings lists the form with the workspace's own sections.
  await page.getByRole('link', { name: 'Request form', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Request form', level: 1 })).toBeVisible()
  await page.getByRole('switch', { name: 'Open the page' }).click()
  await expect(page.getByText('The page opens once prices are on')).toBeVisible()
  await page.getByRole('switch', { name: 'Show prices' }).click()
  await page.getByLabel(/^Minimum order \(/).fill('25')
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'request-form-settings')
  const link = (await page.getByText(/\/r\//).first().textContent())!.trim()
  expect(new URL(link).pathname).toMatch(/^\/r\/[^/]+$/)

  const visitor = await browser.newContext()
  const form = await visitor.newPage()
  await form.goto(link)
  await expect(form.getByRole('heading', { name: /^Get an estimate from / })).toBeVisible()
  await screenshot(form, 'request-form-empty')
  await form.locator('#public-request-model').setInputFiles({
    name: 'bracket.stl',
    mimeType: 'model/stl',
    buffer: boxStl('bracket', 40, 30, 20),
  })
  await expect(form.getByText('40 × 30 × 20 mm')).toBeVisible()
  const estimate = form.getByRole('region', { name: 'Estimate' })
  // Other specs may leave the workspace in another currency, so amounts are read without their symbol.
  await expect(estimate.getByTestId('public-quote-total')).toHaveText(/^\D*25\.00\D*$/)
  await expect(estimate).toContainText(/Includes the minimum order of \D*25\.00/)
  await expect(estimate).toContainText(/^Estimate.*Estimate, final price confirmed by /)
  await screenshot(form, 'request-form-quoted')

  // A model dropped on the picker replaces the one measured.
  const dropped = await form.evaluateHandle(
    (bytes) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array(bytes)], 'plate.stl', { type: 'model/stl' }))
      return transfer
    },
    [...boxStl('plate', 50, 40, 10)],
  )
  await form.getByText('40 × 30 × 20 mm').dispatchEvent('drop', { dataTransfer: dropped })
  await expect(form.getByText('50 × 40 × 10 mm')).toBeVisible()
  await expect(form.getByText('plate.stl')).toBeVisible()

  await form.getByLabel('Copies').fill('20')
  await form.getByLabel('Copies').blur()
  await expect(estimate).not.toContainText('minimum order')
  const perCopy = amount(await estimate.getByText(/ per copy$/).textContent())
  await expect.poll(async () => amount(await estimate.getByTestId('public-quote-total').textContent())).toBeCloseTo(perCopy * 20, 2)

  await form.setViewportSize({ width: 320, height: 720 })
  await expectFitsWidth(form)
  await screenshot(form, 'request-form-quoted-phone')

  // Closing the form takes the page down for everyone, as if the workspace did not exist.
  await page.getByRole('switch', { name: 'Open the page' }).click()
  // The header may still read Saved from the last change, so wait for the page itself to go.
  await expect.poll(async () => (await visitor.request.get(link)).status()).toBe(404)
  expect((await visitor.request.get(new URL('/r/no-such-workspace', link).href)).status()).toBe(404)
  await visitor.close()
})

test('a site the workspace lists frames the form, sized to fit, and any other site is refused', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)
  await page.goto('/settings/pricing')
  await page.getByLabel(/^Labour \(/).fill('19')
  await expect(autosaveStatus(page)).toHaveText('Saved')

  await page.goto('/settings/request-form')
  for (const name of ['Open the page', 'Show prices']) {
    const toggle = page.getByRole('switch', { name })
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click()
  }
  await expect(page.getByText('Add the website you will paste the code on')).toBeVisible()
  await page.getByLabel('Website address').fill('not a site')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText('Enter a website address')).toBeVisible()
  await page.getByLabel('Website address').fill('http://shop.example.test/order')
  await page.getByLabel('Website address').press('Enter')
  await expect(page.getByText('http://shop.example.test', { exact: true })).toBeVisible()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'request-form-embed-settings')
  const snippet = (await page.locator('code').filter({ hasText: '<iframe' }).textContent())!

  const visitor = await browser.newContext()
  // Both sites serve the same pasted snippet; only the listed one may frame the form.
  for (const site of ['http://shop.example.test', 'http://elsewhere.example.test'])
    await visitor.route(`${site}/**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Shop</title><h1>Our prints</h1>${snippet}` }),
    )

  const shop = await visitor.newPage()
  await shop.goto('http://shop.example.test/')
  const framed = shop.frameLocator('iframe')
  await expect(framed.getByRole('heading', { name: /^Get an estimate from / })).toBeVisible()
  // The snippet starts the frame at 640 px; the form's height replaces it.
  await expect.poll(async () => shop.locator('iframe').evaluate((frame) => frame.style.height)).not.toBe('640px')
  await framed
    .locator('#public-request-model')
    .setInputFiles({ name: 'bracket.stl', mimeType: 'model/stl', buffer: boxStl('bracket', 40, 30, 20) })
  await expect(framed.getByText('40 × 30 × 20 mm')).toBeVisible()
  await expect(framed.getByTestId('public-quote-total')).toBeVisible()
  const frameHeight = await shop.locator('iframe').evaluate((frame) => frame.getBoundingClientRect().height)
  const formHeight = await framed.locator('main').evaluate((main) => main.getBoundingClientRect().height)
  expect(Math.abs(frameHeight - formHeight)).toBeLessThanOrEqual(2)
  await screenshot(shop, 'request-form-embedded')

  const elsewhere = await visitor.newPage()
  await elsewhere.goto('http://elsewhere.example.test/')
  // The browser refuses to render the framed page and shows its own error document instead.
  await expect
    .poll(() =>
      elsewhere
        .frames()
        .find((frame) => frame !== elsewhere.mainFrame())
        ?.url(),
    )
    .toMatch(/^chrome-error:/)
  await expect(elsewhere.frameLocator('iframe').getByRole('heading', { name: /^Get an estimate from / })).toHaveCount(0)
  await visitor.close()
})

function amount(text: string | null) {
  return Number(text?.replace(/[^\d.]/g, ''))
}

function autosaveStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: /Sav/ })
}

async function expectFitsWidth(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}
