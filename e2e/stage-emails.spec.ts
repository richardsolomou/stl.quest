import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'

test('an admin chooses the stage emails and corrects a requester’s contact details', async ({ page, browser }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)

  await page.goto('/settings/notifications')
  const stages = page.getByRole('group', { name: 'Emails to requesters' })
  await expect(stages).toBeVisible()
  // Without a mail server the switches still save, and the page says the emails wait for one.
  await expect(stages.getByText('Email delivery is not set up yet')).toBeVisible()
  await expect(page.getByText('Connect your own mail server to write these emails yourself.')).toBeVisible()
  const printing = stages.getByRole('switch', { name: 'Printing' })
  await expect(stages.getByRole('switch', { name: 'Request received' })).toBeChecked()
  await expect(printing).not.toBeChecked()
  await expect(stages.getByRole('switch', { name: 'Finishing' })).not.toBeChecked()
  await expect(stages.getByRole('switch', { name: 'Copies ready' })).toBeChecked()
  await expect(stages.getByRole('switch', { name: 'Request archived' })).not.toBeChecked()
  await printing.click()
  await expect(autosaveStatus(page)).toHaveText('Saved')
  await screenshot(page, 'notifications-desktop')
  await page.reload()
  await expect(printing).toBeChecked()
  await printing.click()
  await expect(autosaveStatus(page)).toHaveText('Saved')

  await page.goto('/')
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const addDialog = page.getByRole('dialog', { name: 'Add a print' })
  await addDialog.getByRole('button', { name: 'Add from link' }).click()
  await addDialog.getByLabel('Title').fill('contact-hinge')
  await addDialog.getByLabel('Source link').fill('https://example.com/models/hinge')
  await addDialog.getByRole('button', { name: 'For someone without an account' }).click()
  await addDialog.getByLabel('Their name').fill('Sam Contact')
  await addDialog.getByLabel('Their email').fill('sam@example.com')
  await addDialog.getByRole('button', { name: 'Add to queue' }).click()
  const card = page.locator('button.card[data-request-name="contact-hinge"]')
  await expect(card.getByLabel('Requested by Sam Contact')).toBeVisible({ timeout: 30_000 })

  await card.click()
  const details = page.getByRole('dialog', { name: 'contact-hinge' })
  await expect(details.getByText('No account · sam@example.com')).toBeVisible()
  await details.getByRole('button', { name: 'Edit contact' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit contact' })
  await edit.getByLabel('Their email').fill('sam@example')
  await expect(edit.getByText('Enter their name and a valid email.')).toBeVisible()
  await expect(edit.getByRole('button', { name: 'Save contact' })).toBeDisabled()
  await edit.getByLabel('Their name').fill('Sam Corrected')
  await edit.getByLabel('Their email').fill('Sam.Corrected@Example.com')
  await screenshot(page, 'contact-edit-desktop')
  await edit.getByRole('button', { name: 'Save contact' }).click()
  await expect(edit).toHaveCount(0)
  await expect(details.getByText('No account · sam.corrected@example.com')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card.getByLabel('Requested by Sam Corrected')).toBeVisible()

  // A link scanner opening the unsubscribe page changes nothing; only its button posts, and a forged token finds nothing.
  const visitor = await browser.newContext()
  const unsubscribe = await visitor.newPage()
  await unsubscribe.setViewportSize({ width: 390, height: 844 })
  const opened = await unsubscribe.goto('/unsubscribe/forged.token')
  expect(opened?.status()).toBe(200)
  expect(opened?.headers()['x-robots-tag']).toBe('noindex, nofollow')
  await expect(unsubscribe.getByRole('heading', { name: 'Stop emails about this request?' })).toBeVisible()
  await screenshot(unsubscribe, 'unsubscribe-phone')
  await unsubscribe.getByRole('button', { name: 'Stop emails' }).click()
  await expect(unsubscribe.getByRole('heading', { name: 'Unsubscribe link not found' })).toBeVisible()
  const posted = await visitor.request.post('/api/unsubscribe/forged.token')
  expect(posted.status()).toBe(404)
  expect(posted.headers()['cache-control']).toBe('no-store')
  await visitor.close()
})

function autosaveStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: /Sav/ })
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}
