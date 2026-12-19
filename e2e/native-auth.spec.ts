import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'

const asked = { action: 'sign-in', challenge: 'c'.repeat(43), next: '/plan', provider: 'google' }

/** No app answers the shell's scheme here, so the address the page asks to go to is read from the browser itself. */
async function handedToShell(page: Page) {
  const devtools = await page.context().newCDPSession(page)
  await devtools.send('Page.enable')
  return new Promise<URL>((resolve) =>
    devtools.on('Page.frameRequestedNavigation', (event) => {
      if (event.url.startsWith('stlquest://')) resolve(new URL(event.url))
    }),
  )
}

test('the page the shell opens hands the provider’s answer back to the shell', async ({ page }) => {
  const answer = { id: 'i'.repeat(32), token: 't'.repeat(43) }
  const handed = handedToShell(page)

  await page.goto(`/native-auth?${new URLSearchParams({ ...asked, complete: 'true' })}#${new URLSearchParams(answer)}`)

  const callback = await handed
  expect(`${callback.protocol}//${callback.host}`).toBe('stlquest://native-auth')
  expect(Object.fromEntries(callback.searchParams)).toEqual({ ...asked, ...answer })
  expect(new URL(page.url()).hash).toBe('')
})

test('the page hands a refused sign-in back to the shell', async ({ page }) => {
  const handed = handedToShell(page)

  await page.goto(`/native-auth?${new URLSearchParams({ ...asked, complete: 'true', error: 'signup_disabled' })}`)

  expect(Object.fromEntries((await handed).searchParams)).toEqual({ ...asked, error: 'signup_disabled' })
})

test('the page says the sign-in did not finish when the shell sent no request', async ({ page }) => {
  await page.goto('/native-auth?complete=true')

  await expect(page.getByText('Sign-in did not finish')).toBeVisible()
})
