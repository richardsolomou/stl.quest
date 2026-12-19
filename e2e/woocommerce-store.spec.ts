import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Page } from '@playwright/test'
import { e2eContainer, e2eDataRoot } from './fixtures/environment'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1' || process.env.CAPTURE_SCREENSHOTS === '1'
const execFileAsync = promisify(execFile)

test('connects a WooCommerce site by its REST API key and records its paid orders', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1280, height: 720 })
  await enterAdminWorkspace(page)
  await page.goto('/settings/online-stores')

  await page.getByRole('button', { name: 'Connect store' }).click()
  const connectStoreDialog = page.getByRole('dialog', { name: 'Connect a store' })
  await connectStoreDialog.getByLabel('Client secret').fill('client-secret')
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

  // A WooCommerce site signs each order update with the secret STL Quest chose; only a paid one names its products.
  const wooSecret = 'e2e-woocommerce-webhook-secret'
  const wooId = await seedWooCommerceConnection('https://shop.example.com', wooSecret)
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
  const site = page.getByRole('region', { name: 'https://shop.example.com' })
  expect((await sendWooOrder('pending')).status()).toBe(204)
  await page.reload()
  await expect(site).toContainText('Waiting')
  expect((await sendWooOrder('processing')).status()).toBe(204)
  await page.reload()
  await expect(site).toContainText('Receiving')
  await expect(page.getByRole('group', { name: 'Products' }).getByRole('listitem').filter({ hasText: 'Cable Clip Set' })).toContainText(
    '1 order · Not chosen yet',
  )
  await screenshot(page, 'online-stores-woocommerce')
  await site.getByRole('button', { name: 'Disconnect' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
  await expect(site).toHaveCount(0)
})

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}

/**
 * Connects a WooCommerce site the way the connect dialog stores one, without reaching it: its key and webhook secret
 * encrypted with the deployment's key, in the workspace the owner last opened, and no webhook to remove on disconnect.
 */
async function seedWooCommerceConnection(site: string, webhookSecret: string) {
  const id = crypto.randomUUID()
  const stored = JSON.stringify({ consumerKey: 'ck_e2e', consumerSecret: 'cs_e2e', webhookSecret })
  const script = [
    "const crypto=require('node:crypto');const fs=require('node:fs');const path=require('node:path');const {DatabaseSync}=require('node:sqlite')",
    'const [dataDir,id,site,stored]=process.argv.slice(1)',
    "const keyFile=path.join(dataDir,'integration-secrets.key')",
    'const configured=process.env.INTEGRATIONS_ENCRYPTION_KEY?.trim()',
    "if(!configured&&!fs.existsSync(keyFile))fs.writeFileSync(keyFile,crypto.randomBytes(32),{mode:0o600,flag:'wx'})",
    "const key=configured?Buffer.from(configured,'base64url'):fs.readFileSync(keyFile)",
    "const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',key,iv)",
    "const ciphertext=Buffer.concat([cipher.update(stored,'utf8'),cipher.final()])",
    "const credentials=JSON.stringify({version:1,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')})",
    "const db=new DatabaseSync(path.join(dataDir,'stlquest.sqlite'));db.exec('PRAGMA busy_timeout=5000')",
    // Other specs may leave more workspaces behind; the page shows the one the owner's latest session has open.
    "const workspace=db.prepare('SELECT s.activeOrganizationId AS id FROM session s JOIN user u ON u.id=s.userId WHERE u.email=? AND s.activeOrganizationId IS NOT NULL ORDER BY s.updatedAt DESC LIMIT 1').get('owner@example.com')",
    "if(!workspace)throw new Error('the owner has no open workspace')",
    "db.prepare('INSERT INTO store_connections (workspace_id,id,provider,shop,credentials_json,created_at) VALUES (?,?,?,?,?,?)').run(workspace.id,id,'woocommerce',site,credentials,Date.now())",
  ].join(';')
  const args = ['-e', script, path.join(e2eDataRoot, 'data'), id, site, stored]
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) await execFileAsync('node', args)
  else await execFileAsync('docker', ['exec', e2eContainer('main'), 'node', ...args])
  return id
}
