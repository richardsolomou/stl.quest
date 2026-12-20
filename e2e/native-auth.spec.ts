import { expect, test } from './fixtures/test'

const attempt = 'a'.repeat(43)

test('the page a native sign-in returns to sends the person back to the app', async ({ page }) => {
  await page.goto(`/native-auth/return?attempt=${attempt}`)

  await expect(page.getByText('Continue in the STL Quest app')).toBeVisible()
  await expect(page.getByText('Sign-in did not finish')).toHaveCount(0)
})

test('the page says a refused native sign-in did not finish', async ({ page }) => {
  await page.goto(`/native-auth/return?attempt=${attempt}&error=signup_disabled`)

  await expect(page.getByText('Sign-in did not finish')).toBeVisible()
})

test('the custom-scheme sign-in page is gone', async ({ page }) => {
  const response = await page.goto('/native-auth?action=sign-in&provider=google&next=%2F&challenge=' + 'c'.repeat(43))

  expect(response?.status()).toBe(404)
})

test('the return page keeps telemetry off', async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_TELEMETRY !== '1', 'needs a build with PostHog')
  const postHogStarted = () =>
    page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('ph_') && key.endsWith('_posthog')))

  await page.goto(`/native-auth/return?attempt=${attempt}`)
  await expect(page.getByText('Continue in the STL Quest app')).toBeVisible()
  // The server rendered that text; PostHog could only start once the client hydrates, which ends TanStack's bootstrap,
  // and it saves its key a moment after it starts, within a second where it runs.
  await page.waitForFunction(() => !('$_TSR' in window))
  await page.waitForTimeout(3000)
  expect(await postHogStarted()).toBe(false)

  await page.goto('/sign-in')
  await expect.poll(postHogStarted).toBe(true)
})
