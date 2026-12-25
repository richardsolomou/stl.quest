import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { BrowserContext, Page } from '@playwright/test'
import { holdScripts } from './fixtures/hydration'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'
// The owner's session from the first test, so the spec signs in once: sign-in allows only ten attempts a minute per address.
let ownerSession: Awaited<ReturnType<BrowserContext['cookies']>> | undefined

test('a signed-out visitor measures a model on the public form and sees the workspace estimate', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)
  ownerSession = await page.context().cookies()

  // The form quotes from saved rates only, so the workspace prices its work first.
  await page.goto('/settings/pricing')
  await page.getByLabel(/^Labour \(/).fill('18')
  await expect(autosaveStatus(page)).toHaveText('Saved')

  // Settings lists the form with the workspace's own sections.
  await page.getByRole('link', { name: 'Request form', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Request form', level: 1 })).toBeVisible()
  await page.getByRole('switch', { name: 'Open the page' }).click()
  await page.getByRole('switch', { name: 'Show prices' }).click()
  await page.getByLabel(/^Minimum order \(/).fill('25')
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'request-form-settings')
  const link = (await page.getByText(/\/r\//).first().textContent())!.trim()
  expect(new URL(link).pathname).toMatch(/^\/r\/[^/]+$/)

  const visitor = await browser.newContext()
  const form = await visitor.newPage()
  await form.goto(link)
  await expect(form.getByRole('heading', { name: /^Request a print from / })).toBeVisible()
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
  if (ownerSession) await page.context().addCookies(ownerSession)
  else await enterAdminWorkspace(page)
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
  // Both sites serve the same pasted snippet over real HTTP on this machine, as Chrome lets only a local page frame the
  // local server; only the listed one may frame the form.
  const shopSite = await localSite()
  const elsewhereSite = await localSite()
  await page.getByLabel('Website address').fill(`${shopSite.origin}/order`)
  await page.getByLabel('Website address').press('Enter')
  await expect(page.getByText(shopSite.origin, { exact: true })).toBeVisible()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'request-form-embed-settings')
  const snippet = (await page.locator('code').filter({ hasText: '<iframe' }).textContent())!
  // The snippet shows before the autosave lands, so wait until the form's page opens to the site.
  const formPage = new URL(/src="([^"]+)"/.exec(snippet)![1].replaceAll('&amp;', '&')).pathname
  await expect
    .poll(async () => (await page.request.get(formPage)).headers()['content-security-policy'])
    .toContain(`frame-ancestors ${shopSite.origin}`)
  for (const site of [shopSite, elsewhereSite]) site.serve(`<!doctype html><title>Shop</title><h1>Our prints</h1>${snippet}`)

  const visitor = await browser.newContext()
  const shop = await visitor.newPage()
  await shop.goto(shopSite.origin)
  const framed = shop.frameLocator('iframe')
  await expect(framed.getByRole('heading', { name: /^Request a print from / })).toBeVisible()
  // The shop's own page shows through around the ticket.
  expect(
    await framed
      .locator('body')
      .evaluate((body) => [body, document.documentElement].map((element) => getComputedStyle(element).backgroundColor)),
  ).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
  // The snippet starts the frame at 640 px; the form's height replaces it.
  await expect.poll(async () => shop.locator('iframe').evaluate((frame) => frame.style.height)).not.toBe('640px')
  await framed
    .locator('#public-request-model')
    .setInputFiles({ name: 'bracket.stl', mimeType: 'model/stl', buffer: boxStl('bracket', 40, 30, 20) })
  await expect(framed.getByText('40 × 30 × 20 mm')).toBeVisible()
  await expect(framed.getByTestId('public-quote-total')).toBeVisible()
  // The frame follows the form's height a message later each time it changes.
  await expect
    .poll(async () => {
      const frameHeight = await shop.locator('iframe').evaluate((frame) => frame.getBoundingClientRect().height)
      const formHeight = await framed.locator('main').evaluate((main) => main.getBoundingClientRect().height)
      return Math.abs(frameHeight - formHeight)
    })
    .toBeLessThanOrEqual(2)
  await screenshot(shop, 'request-form-embedded')

  const elsewhere = await visitor.newPage()
  const refusals: string[] = []
  elsewhere.on('console', (message) => refusals.push(message.text()))
  await elsewhere.goto(elsewhereSite.origin)
  // The browser refuses to render the framed page for the form's framing policy, and shows its own error document instead.
  await expect.poll(() => refusals.find((text) => text.includes('frame-ancestors'))).toContain(shopSite.origin)
  await expect(elsewhere.frameLocator('iframe').getByRole('heading', { name: /^Request a print from / })).toHaveCount(0)
  await visitor.close()
  await Promise.all([shopSite.close(), elsewhereSite.close()])
})

test('a signed-out visitor sends a priced request and the operator finds it in Queue with their contact and estimate', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  if (ownerSession) await page.context().addCookies(ownerSession)
  else await enterAdminWorkspace(page)
  await page.goto('/settings/pricing')
  await page.getByLabel(/^Labour \(/).fill('20')
  await expect(autosaveStatus(page)).toHaveText('Saved')

  await page.goto('/settings/request-form')
  for (const name of ['Open the page', 'Show prices']) {
    const toggle = page.getByRole('switch', { name })
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click()
  }
  const protection = page.getByRole('group', { name: 'Spam protection' })
  await expect(protection).toBeVisible()
  await screenshot(page, 'request-form-protection-settings')
  // The Turnstile keys save together, a malformed key is refused, and the check comes off again before visitors arrive.
  await protection.getByLabel('Site key').fill('not a key!')
  await protection.getByLabel('Secret key').fill('e2e-secret-key')
  await protection.getByRole('button', { name: 'Save keys' }).click()
  await expect(protection.getByText('Paste the key exactly as Turnstile shows it.')).toBeVisible()
  await protection.getByLabel('Site key').fill('e2e-site-key')
  await protection.getByRole('button', { name: 'Save keys' }).click()
  await expect(protection.getByText('e2e-site-key', { exact: true })).toBeVisible()
  await protection.getByRole('button', { name: 'Remove check' }).click()
  await expect(protection.getByLabel('Site key')).toHaveValue('')
  const link = (await page.getByText(/\/r\//).first().textContent())!.trim()
  // The switches may already be on from the specs before, so nothing saves; wait for the page itself to show prices.
  await expect.poll(async () => (await page.request.get(link)).text()).toContain('to see what printing it would cost')

  // Names unique to this run, so a retried or repeated run never finds an earlier request or a held address.
  const run = Date.now().toString(36)
  const model = `form-bracket-${run}`
  const email = `visitor-${run}@example.com`
  const visitor = await browser.newContext()
  const form = await visitor.newPage()
  // On a slow connection the page shows before its scripts load, and what the visitor fills in by then stays.
  const releaseScripts = await holdScripts(form)
  await form.goto(link, { waitUntil: 'commit' })
  await expect(form.getByRole('heading', { name: /^Request a print from / })).toBeVisible()
  const send = form.getByRole('button', { name: 'Send request' })
  await expect(send).toBeDisabled()
  await form.locator('#public-request-model').setInputFiles({
    name: `${model}.stl`,
    mimeType: 'model/stl',
    buffer: boxStl(model, 40, 30, 20),
  })
  await form.getByLabel('Copies').fill('2')
  await form.getByLabel('Notes').fill('Black, please')
  await form.getByLabel('Your name').fill('Morgan Visitor')
  await form.getByLabel('Your email').fill('morgan@example')
  releaseScripts()
  await expect(form.getByText('40 × 30 × 20 mm')).toBeVisible()
  await expect(form.getByLabel('Copies')).toHaveValue('2')
  await expect(form.getByLabel('Notes')).toHaveValue('Black, please')
  const total = form.getByRole('region', { name: 'Estimate' }).getByTestId('public-quote-total')
  await expect(total).toBeVisible()
  await expect.poll(async () => amount(await total.textContent())).toBeGreaterThan(0)
  const quoted = amount(await total.textContent())

  await send.click()
  await expect(form.getByText('Enter your name and an email address.')).toBeVisible()
  await form.getByLabel('Your email').fill(email)
  await screenshot(form, 'request-form-filled')
  await send.click()
  // Without email delivery the form cannot send a confirmation link, so it says the workspace has the request.
  await expect(form.getByText(/ has your request and will get back to you by email\.$/)).toBeVisible({ timeout: 30_000 })
  await screenshot(form, 'request-form-sent')
  await form.setViewportSize({ width: 320, height: 720 })
  await expectFitsWidth(form)
  await screenshot(form, 'request-form-sent-phone')

  // The request waits in Queue, named after its model, with the visitor's contact and the estimate they saw.
  await page.goto('/')
  const card = page.locator(`[data-status="todo"] button.card[data-request-name="${model}"]`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByLabel('Requested by Morgan Visitor')).toBeVisible()
  await card.click()
  const details = page.getByRole('dialog', { name: model })
  await expect(details.getByText(`No account · ${email}`)).toBeVisible()
  await expect(details.getByText('Sent through the request form · Email not confirmed yet')).toBeVisible()
  const estimate = details.getByTestId('request-form-quote')
  await expect(estimate).toContainText('for 2 copies')
  expect(amount((await estimate.textContent())!.split(' for ')[0])).toBeCloseTo(quoted, 2)
  await screenshot(page, 'request-form-in-queue')
  await page.keyboard.press('Escape')
  // The specs after this one share the workspace and read the whole To do column, so the request goes again.
  await card.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page
    .getByRole('alertdialog', { name: `Delete 2 copies of “${model}”?` })
    .getByRole('button', { name: 'Delete copies' })
    .click()
  await expect(card).toHaveCount(0)

  // With prices off, the form measures the model but shows no price at all.
  await page.goto('/settings/request-form')
  await page.getByRole('switch', { name: 'Show prices' }).click()
  // The header may still read Saved from the last change, so wait for the page to drop its priced wording.
  await expect.poll(async () => (await visitor.request.get(link)).text()).not.toContain('to see what printing it would cost')
  // The page stays open without prices, so settings still offer its link.
  await expect(page.getByText(link, { exact: true })).toBeVisible()
  await form.goto(link)
  await form.locator('#public-request-model').setInputFiles({
    name: 'unpriced.stl',
    mimeType: 'model/stl',
    buffer: boxStl('unpriced', 40, 30, 20),
  })
  await expect(form.getByText('40 × 30 × 20 mm')).toBeVisible()
  await expect(form.getByRole('region', { name: 'Estimate' })).toHaveCount(0)
  await expect(form.getByText(/per copy|minimum order/i)).toHaveCount(0)
  await screenshot(form, 'request-form-unpriced-phone')
  await visitor.close()
})

/** A website on this machine at its own origin, serving whatever page `serve` last set. */
async function localSite() {
  let html = ''
  const server = http.createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(html))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    serve: (page: string) => (html = page),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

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
