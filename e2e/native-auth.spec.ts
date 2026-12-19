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

test('the page the shell opens starts the sign-in and sends the browser to the provider', async ({ page }) => {
  const provider = 'https://provider.invalid/authorize?state=s'
  let started: unknown
  await page.route('**/api/auth/native-auth-token/start', async (route) => {
    started = route.request().postDataJSON()
    await route.fulfill({ json: { url: provider } })
  })
  await page.route('https://provider.invalid/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Provider</title>' }))

  await page.goto(`/native-auth?${new URLSearchParams({ ...asked, requestSignUp: 'true' })}`)

  await expect(page).toHaveURL(provider)
  expect(started).toEqual({ ...asked, requestSignUp: true })
})

test('the page keeps telemetry off while its address holds the answer', async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_TELEMETRY !== '1', 'needs a build with PostHog')
  const postHogStarted = () =>
    page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('ph_') && key.endsWith('_posthog')))

  await page.goto('/native-auth?complete=true')
  await expect(page.getByText('Sign-in did not finish')).toBeVisible()
  // The server rendered that text; PostHog could only start once the client hydrates, which ends TanStack's bootstrap,
  // and it saves its key a moment after it starts, within a second where it runs.
  await page.waitForFunction(() => !('$_TSR' in window))
  await page.waitForTimeout(3000)
  expect(await postHogStarted()).toBe(false)

  await page.goto('/sign-in')
  await expect.poll(postHogStarted).toBe(true)
})
