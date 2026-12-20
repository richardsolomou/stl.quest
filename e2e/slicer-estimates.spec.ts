import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Locator } from '@playwright/test'
import { e2eContainer, e2eDataRoot } from './fixtures/environment'
import { boxStl } from './fixtures/stl'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const execFileAsync = promisify(execFile)

test('a slicer worker claims a print, downloads its model, and stores its estimate', async ({ page }) => {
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
  await seedQuotingPreset('Estimate printer')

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
})

async function choose(select: Locator, option: string) {
  await select.click()
  await select.page().getByRole('option', { name: option, exact: true }).click()
  await expect(select).toContainText(option)
}

/** Approves a quoting preset bound to the named printer, as the operator's preset form will store one. */
async function seedQuotingPreset(printerName: string) {
  const script = [
    "const crypto=require('node:crypto');const path=require('node:path');const {DatabaseSync}=require('node:sqlite')",
    'const [dataDir,printerName]=process.argv.slice(1)',
    "const db=new DatabaseSync(path.join(dataDir,'stlquest.sqlite'));db.exec('PRAGMA busy_timeout=5000')",
    // Other specs may leave more workspaces behind; the page shows the one the owner's latest session has open.
    "const workspace=db.prepare('SELECT s.activeOrganizationId AS id FROM session s JOIN user u ON u.id=s.userId WHERE u.email=? AND s.activeOrganizationId IS NOT NULL ORDER BY s.updatedAt DESC LIMIT 1').get('owner@example.com')",
    "if(!workspace)throw new Error('the owner has no open workspace')",
    "const printer=db.prepare('SELECT id FROM printers WHERE workspace_id=? AND name=?').get(workspace.id,printerName)",
    "if(!printer)throw new Error('no printer named '+printerName)",
    'const profiles={machine:\'{"printer_model":"E2E"}\',process:\'{"layer_height":"0.2"}\',filament:\'{}\'}',
    // The profiles are already canonical, so this is the digest `quotingPresetDigest` gives.
    "const digest=crypto.createHash('sha256').update(['orcaslicer',profiles.machine,profiles.process,profiles.filament].join('\\n')).digest('hex')",
    'const now=Date.now()',
    "db.prepare('INSERT INTO quoting_presets (workspace_id,id,position,name,printer_id,engine,machine_profile,process_profile,filament_profile,digest,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(workspace.id,crypto.randomUUID(),0,'E2E preset',printer.id,'orcaslicer',profiles.machine,profiles.process,profiles.filament,digest,now,now)",
  ].join(';')
  const args = ['-e', script, path.join(e2eDataRoot, 'data'), printerName]
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) await execFileAsync('node', args)
  else await execFileAsync('docker', ['exec', e2eContainer('main'), 'node', ...args])
}
