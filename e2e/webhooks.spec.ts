import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'

test('adds a webhook endpoint, sends a test event, and keeps it switched off while another tab edits its events', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 720 })
  await enterAdminWorkspace(page)

  // An endpoint shows its signing secret once, and its test event is attempted within seconds: a receiver that refuses
  // the connection leaves the delivery pending, with its next attempt in the log.
  await page.goto('/settings/webhooks')
  await expect(page.getByText('No endpoints yet. Add one to start sending events.')).toBeVisible()
  await page.getByRole('button', { name: 'Add endpoint' }).click()
  const addEndpoint = page.getByRole('dialog', { name: 'Add endpoint' })
  await addEndpoint.getByLabel('URL').fill('http://127.0.0.1:9/hooks')
  await addEndpoint.getByRole('checkbox', { name: /Request deleted/ }).click()
  await addEndpoint.getByRole('button', { name: 'Add endpoint' }).click()
  await expect(addEndpoint.getByText(/^whsec_/)).toBeVisible()
  await screenshot(page, 'webhook-secret')
  await addEndpoint.getByRole('button', { name: 'Done' }).click()
  const webhook = page.getByRole('region', { name: '127.0.0.1:9/hooks' })
  await expect(webhook).toContainText('7 events')
  await webhook.getByRole('button', { name: 'Send test event' }).click()
  const deliveries = webhook.locator('[data-webhook-deliveries]')
  await expect(deliveries).toContainText('Test event')
  await expect(deliveries).toContainText('Could not connect', { timeout: 30_000 })
  await expect(deliveries).toContainText('Next attempt')
  await deliveries.scrollIntoViewIfNeeded()
  await screenshot(page, 'webhook-deliveries')
  await page.setViewportSize({ width: 320, height: 800 })
  await webhook.scrollIntoViewIfNeeded()
  await screenshot(page, 'webhook-endpoint-320')
  await deliveries.scrollIntoViewIfNeeded()
  await screenshot(page, 'webhook-deliveries-320')
  await page.setViewportSize({ width: 1280, height: 720 })

  // Switching an endpoint off in another tab holds while this tab is mid-edit: ticking an event here saves the events
  // and never turns the endpoint back on.
  await webhook.getByRole('checkbox', { name: /Request deleted/ }).click()
  await expect(page.getByRole('status').filter({ hasText: /Sav/ })).toHaveText('Saved')
  const otherTab = await page.context().newPage()
  await otherTab.goto('/settings/webhooks')
  const otherWebhook = otherTab.getByRole('region', { name: '127.0.0.1:9/hooks' })
  await expect(otherWebhook.getByRole('checkbox', { name: /Request deleted/ })).toBeChecked()
  await otherWebhook.getByRole('switch', { name: 'Send events to 127.0.0.1:9/hooks' }).click()
  await expect(otherWebhook.getByText('Off', { exact: true })).toBeVisible()
  await otherTab.close()
  await page.bringToFront()
  await expect(webhook.getByText('Off', { exact: true })).toBeVisible()
  await webhook.getByRole('checkbox', { name: /Plate failed/ }).click()
  await expect(webhook).toContainText('7 events')
  await page.reload()
  await expect(webhook.getByText('Off', { exact: true })).toBeVisible()
  await expect(webhook).toContainText('7 events')

  // An endpoint that is off sends nothing, so its log keeps the pending delivery without a next attempt.
  await webhook.getByRole('button', { name: 'Show deliveries' }).click()
  await expect(deliveries).toContainText('Could not connect')
  await expect(deliveries).not.toContainText('Next attempt')
  await deliveries.scrollIntoViewIfNeeded()
  await screenshot(page, 'webhook-deliveries-off')

  await webhook.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Delete endpoint' }).click()
  await expect(page.getByText('No endpoints yet. Add one to start sending events.')).toBeVisible()
})

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}
