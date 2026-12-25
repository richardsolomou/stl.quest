import type { Page } from '@playwright/test'

/** Holds every script request until the returned function runs, so a test can fill in the server-rendered page first. */
export async function holdScripts(page: Page) {
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\.m?js(\?|$)/, async (route) => {
    await released
    await route.continue()
  })
  return release
}
