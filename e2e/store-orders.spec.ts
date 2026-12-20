import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { seedShopifyConnection } from './fixtures/stores'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1' || process.env.CAPTURE_SCREENSHOTS === '1'
const shop = 'harbour-prints.myshopify.com'

test('turns a paid store order into a request for its buyer, which gets its product’s model once one is chosen', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)

  // The model a product will print: an ordinary request with a model file.
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const addDialog = page.getByRole('dialog', { name: 'Add a print' })
  await addDialog.getByRole('button', { name: 'Upload files' }).click()
  await addDialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'lantern-master.stl', mimeType: 'model/stl', buffer: boxStl('lantern-master', 12, 12, 20) })
  await addDialog.getByLabel('Name', { exact: true }).fill('lantern-master')
  await addDialog.getByRole('button', { name: 'Add 1 print' }).click()
  await expect(page.locator('button.card[data-request-name="lantern-master"]')).toBeVisible({ timeout: 30_000 })

  const secret = 'e2e-store-orders-client-secret'
  const connectionId = await seedShopifyConnection(shop, secret)
  const order = JSON.stringify({
    id: 4401,
    admin_graphql_api_id: 'gid://shopify/Order/4401',
    name: '#2001',
    email: 'Sam.Buyer@Example.com',
    customer: { first_name: 'Sam', last_name: 'Buyer' },
    line_items: [
      {
        id: 5501,
        admin_graphql_api_id: 'gid://shopify/LineItem/5501',
        product_id: 6601,
        title: 'Harbour Lantern',
        variant_title: 'Large',
        quantity: 2,
        properties: [
          { name: 'Engraving', value: 'For Sam' },
          { name: '_storefront', value: 'hidden' },
        ],
      },
    ],
  })
  const sendOrder = (signWith: string) =>
    page.request.post(`/api/stores/shopify/${connectionId}`, {
      headers: {
        'content-type': 'application/json',
        'x-shopify-topic': 'orders/paid',
        'x-shopify-hmac-sha256': crypto.createHmac('sha256', signWith).update(order).digest('base64'),
      },
      data: order,
    })
  expect((await sendOrder('not-the-client-secret')).status()).toBe(401)
  expect((await sendOrder(secret)).status()).toBe(204)
  // A replayed delivery makes nothing twice.
  expect((await sendOrder(secret)).status()).toBe(204)

  // Nobody chose what the product prints as yet, so its request waits in the queue without a model.
  await page.goto('/')
  const card = page.locator('button.card[data-request-name="Harbour Lantern — Large"]')
  await expect(card).toHaveCount(1)
  await expect(card.getByLabel('Requested by Sam Buyer')).toBeVisible()
  await card.click()
  const details = page.getByRole('dialog', { name: 'Harbour Lantern — Large' })
  await expect(details.getByText('No account · sam.buyer@example.com')).toBeVisible()
  await expect(details.getByText('Shopify order #2001\nEngraving: For Sam')).toBeVisible()
  await expect(details.getByText('hidden')).toHaveCount(0)
  const source = details.getByRole('link', { name: 'Open source link' })
  await expect(source).toHaveAttribute('href', `https://${shop}/admin/orders/4401`)
  await expect(source).toHaveText('Shopify order #2001')
  await expect(details.getByText('Waiting for this product’s model, which is copied here once the product is linked to one.')).toBeVisible()
  await expect(details.getByText('Link only — no model file is stored.')).toHaveCount(0)
  await screenshot(page, 'store-order-request')
  await page.keyboard.press('Escape')

  // Choosing the product's model copies it to the request that waited for one.
  await page.goto('/settings/online-stores')
  const product = page.getByRole('group', { name: 'Products' }).getByRole('listitem').filter({ hasText: 'Harbour Lantern' })
  await expect(product).toContainText('1 order · Not chosen yet')
  await product.getByRole('button', { name: 'Choose what Harbour Lantern prints as' }).click()
  const productDialog = page.getByRole('dialog', { name: 'What Harbour Lantern prints as' })
  await productDialog.getByRole('combobox', { name: 'Model' }).click()
  await productDialog.getByRole('combobox', { name: 'Model' }).fill('lantern-master')
  await page.getByRole('option', { name: /lantern-master/ }).click()
  await expect(productDialog).toContainText('Saved')
  await productDialog.getByRole('button', { name: 'Done' }).click()

  await page.goto('/')
  await card.click()
  await expect(source).toHaveText('Shopify order #2001')
  await expect(details.getByText('Waiting for this product’s model, which is copied here once the product is linked to one.')).toHaveCount(
    0,
  )
  await screenshot(page, 'store-order-request-modelled')
  await page.keyboard.press('Escape')

  await page.goto('/settings/online-stores')
  await page.getByRole('region', { name: shop }).getByRole('button', { name: 'Disconnect' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByRole('region', { name: shop })).toHaveCount(0)
})

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}
