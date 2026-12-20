import type { Locator, Page } from '@playwright/test'
import { boxStl } from './fixtures/stl'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

test('an operator connects a slicer worker and approves a preset, and the worker’s estimate shows on the request', async ({ page }) => {
  test.setTimeout(120_000)
  await enterAdminWorkspace(page)

  // A filament printer of its own, so the preset bound to it estimates this spec's print and no other spec's.
  await page.goto('/settings/printers')
  await page.getByRole('button', { name: 'Add printer', exact: true }).click()
  await page.getByRole('button', { name: 'Custom printer' }).click()
  const printerDialog = page.getByRole('dialog', { name: /printer/i })
  await printerDialog.getByRole('group', { name: 'Print type' }).getByRole('button', { name: 'Filament' }).click()
  await printerDialog.getByLabel('Name', { exact: true }).fill('Estimate printer')
  await page.getByRole('dialog', { name: 'Estimate printer' }).getByRole('button', { name: 'Done' }).click()

  const model = boxStl('estimate-model', 20, 20, 10)
  await page.goto('/')
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const upload = page.getByRole('dialog', { name: 'Add a print' })
  await upload.getByRole('button', { name: 'Upload files' }).click()
  await upload.locator('input[type=file]').setInputFiles({ name: 'estimate-model.stl', mimeType: 'model/stl', buffer: model })
  await upload.getByLabel('Name').fill('estimate-model')
  const printType = upload.getByLabel('Print type for estimate-model')
  if (await printType.count()) await choose(printType, 'Filament')
  await upload.getByRole('button', { name: 'Add 1 print' }).click()
  const card = page.locator('button.card[data-request-name="estimate-model"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.click()
  const requestDialog = page.getByRole('dialog', { name: 'estimate-model' })
  await requestDialog.getByRole('button', { name: 'Edit' }).click()
  await choose(requestDialog.getByRole('combobox', { name: 'Printer', exact: true }), 'Estimate printer')
  await requestDialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(requestDialog).toHaveCount(0)

  await page.goto('/settings/api')
  await page.getByRole('button', { name: 'New token' }).click()
  const tokenDialog = page.getByRole('dialog', { name: 'New API token' })
  await tokenDialog.getByLabel('Name').fill('Estimate worker')
  await tokenDialog.getByLabel('Access').click()
  await page.getByRole('option', { name: 'Slicer worker' }).click()
  await tokenDialog.getByRole('button', { name: 'Create token' }).click()
  const token = (await page
    .getByRole('dialog', { name: 'Copy your token' })
    .getByText(/^stlq_slicer_/)
    .textContent())!
  await page.getByRole('dialog', { name: 'Copy your token' }).getByRole('button', { name: 'Done' }).click()
  const worker = { authorization: `Bearer ${token}` }

  // No preset yet, so there is nothing to estimate.
  expect((await page.request.post('/api/v1/estimate-jobs', { headers: worker })).status()).toBe(204)

  // The worker has called in, so Settings shows it connected, and the operator approves a preset bound to the printer.
  await page.goto('/settings/slicer-estimates')
  const workers = page.locator('[data-slicer-workers]')
  await expect(workers.locator('li', { hasText: 'Estimate worker' })).toContainText('Connected')
  await addQuotingPreset(page, 'E2E preset', 'Estimate printer')
  const presetRow = page.locator('[data-quoting-presets]').getByRole('button', { name: 'Edit E2E preset' })
  await expect(presetRow).toContainText('For Estimate printer')

  const claimed = await page.request.post('/api/v1/estimate-jobs', { headers: worker })
  expect(claimed.status()).toBe(201)
  const job = (await claimed.json()) as {
    id: string
    attempt: number
    model: { format: string; url: string }
    preset: { name: string; digest: string; profiles: Record<string, unknown> }
  }
  expect(claimed.headers().location).toBe(`/api/v1/estimate-jobs/${job.id}`)
  expect(job).toMatchObject({
    attempt: 1,
    model: { format: 'stl', url: `/api/v1/estimate-jobs/${job.id}/model` },
    preset: { name: 'E2E preset', profiles: { machine: { printer_model: 'E2E' }, process: { layer_height: '0.2' }, filament: {} } },
  })

  const download = await page.request.get(job.model.url, { headers: worker })
  expect(download.status()).toBe(200)
  expect(Buffer.from(await download.body()).equals(model)).toBe(true)

  const stored = await page.request.post(`/api/v1/estimate-jobs/${job.id}/result`, {
    headers: worker,
    data: { seconds: 3600, grams: 12.5, engineVersion: '2.3.1', presetDigest: job.preset.digest },
  })
  expect({ status: stored.status(), body: await stored.json() }).toEqual({
    status: 200,
    body: { id: job.id, status: 'done', seconds: 3600, grams: 12.5 },
  })
  // The estimate is current, so the next poll finds nothing, and the token still reads nothing else.
  expect((await page.request.post('/api/v1/estimate-jobs', { headers: worker })).status()).toBe(204)
  expect((await page.request.get('/api/v1/requests', { headers: worker })).status()).toBe(403)

  // The operator sees the slicer's figures beside the geometry estimate, and the preset counts what it estimated.
  await page.goto('/')
  await page.locator('button.card[data-request-name="estimate-model"]').click()
  const estimate = page.getByRole('dialog', { name: 'estimate-model' }).getByTestId('request-slicer-estimate')
  await expect(estimate).toContainText('12.5 g · 1h per copy')
  await expect(estimate).toContainText('Preset E2E preset · 2.3.1')
  await expect(estimate).toContainText('Not yet measured against recorded plates.')
  await page.goto('/settings/slicer-estimates')
  await expect(presetRow).toContainText('1 estimated')
})

async function choose(select: Locator, option: string) {
  await select.click()
  await select.page().getByRole('option', { name: option, exact: true }).click()
  await expect(select).toContainText(option)
}

/** Adds a quoting preset through Settings with the three profiles an operator exports from their slicer. */
async function addQuotingPreset(page: Page, name: string, printerName: string) {
  await page.getByRole('button', { name: 'Add preset', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New preset' })
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  const named = page.getByRole('dialog', { name })
  await choose(named.getByRole('combobox', { name: 'Printer', exact: true }), printerName)
  const profiles = { machine: { printer_model: 'E2E' }, process: { layer_height: '0.2' }, filament: {} }
  for (const [kind, profile] of Object.entries(profiles)) {
    await named.locator(`#quoting-preset-${kind}`).setInputFiles({
      name: `${kind}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(profile)),
    })
    await expect(named.getByTestId(`quoting-preset-${kind}-state`)).toHaveText('Loaded')
  }
  await named.getByRole('button', { name: 'Done' }).click()
  await expect(named).toHaveCount(0)
}
