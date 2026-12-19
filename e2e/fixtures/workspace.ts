import type { BrowserContext, Page } from '@playwright/test'
import { expect } from './test'

export const password = 'correct-horse-battery-staple'

/**
 * The owner's session from the worker's last sign-in. Later specs reuse it, because the sign-in route allows 10 attempts
 * a minute per address and the isolated specs share one server.
 */
let ownerSession: Awaited<ReturnType<BrowserContext['cookies']>> | undefined

/** Signs in as the owner the isolated specs share, setting the deployment up with one resin printer on first use. */
export async function enterAdminWorkspace(page: Page) {
  const addPrint = page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' })
  const setupButton = page.getByRole('button', { name: 'Set up STL Quest' })
  const signInButton = page.getByRole('button', { name: 'Sign in', exact: true })
  if (ownerSession) await page.context().addCookies(ownerSession)
  await page.goto('/')
  // A spec that signs the owner out everywhere, or changes their password, ends the reused session; then sign in again.
  await expect(addPrint.or(setupButton).or(signInButton)).toBeVisible()
  if (await addPrint.isVisible()) return
  if (await signInButton.isVisible()) {
    await expect(page.locator('form[data-hydrated="true"]')).toBeVisible()
    await page.getByLabel('Email').fill('owner@example.com')
    await page.getByLabel('Password').fill(password)
    await signInButton.click()
    await expect(addPrint).toBeVisible()
    ownerSession = await page.context().cookies()
    return
  }

  await setupButton.click()
  await page.getByLabel('Name').fill('Owner')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill(password)
  await page.getByLabel('Password').press('Enter')
  await page.getByRole('button', { name: 'Use this folder' }).click()
  if (!(await page.getByRole('button', { name: /^Edit / }).count())) {
    await page.getByRole('button', { name: 'Add printer' }).click()
    await page.getByRole('button', { name: 'Custom printer' }).click()
    await page.getByLabel('Name', { exact: true }).fill('Resin printer')
    await page.getByRole('button', { name: 'Done' }).click()
  }
  await page.getByRole('button', { name: 'Save and continue' }).click()
  ownerSession = await page.context().cookies()
}
