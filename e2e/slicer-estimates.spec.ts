import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Locator, Page } from '@playwright/test'
import { benchmark, stl } from '../slicer-worker/fixtures'
import { canonicalProfile, quotingPresetDigestInput } from '../src/core/quotingPresets'
import { e2eContainer, e2eDataRoot, e2ePort } from './fixtures/environment'
import { boxStl } from './fixtures/stl'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const execFileAsync = promisify(execFile)

test('a slicer worker claims a print, downloads its model, and stores its estimate', async ({ page }) => {
  test.setTimeout(120_000)
  await enterAdminWorkspace(page)

  const model = boxStl('estimate-model', 20, 20, 10)
  const token = await printToEstimate(page, { printer: 'Estimate printer', name: 'estimate-model', model })
  const worker = { authorization: `Bearer ${token}` }

  // No preset yet, so there is nothing to estimate.
  expect((await page.request.post('/api/v1/estimate-jobs', { headers: worker })).status()).toBe(204)
  await seedQuotingPreset('Estimate printer', { machine: { printer_model: 'E2E' }, process: { layer_height: '0.2' }, filament: {} })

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
    preset: {
      name: 'Estimate printer preset',
      profiles: { machine: { printer_model: 'E2E' }, process: { layer_height: '0.2' }, filament: {} },
    },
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

// The worker image runs against this build when SLICER_WORKER_IMAGE names it: `docker build -t <name> slicer-worker`.
const workerImage = process.env.SLICER_WORKER_IMAGE

test('the slicer worker image estimates a print with its engine and posts the estimate', async ({ page }) => {
  test.skip(!workerImage, 'SLICER_WORKER_IMAGE names no slicer worker image')
  test.setTimeout(300_000)
  await enterAdminWorkspace(page)
  const token = await printToEstimate(page, { printer: 'Worker printer', name: 'worker-benchmark', model: stl(benchmark()) })
  // As an operator exports them from the engine: named for themselves, inheriting the engine's own presets.
  await seedQuotingPreset('Worker printer', {
    machine: { type: 'machine', name: 'Quote A1', from: 'User', inherits: 'Bambu Lab A1 0.4 nozzle' },
    process: { type: 'process', name: 'Quote 0.20', from: 'User', inherits: '0.20mm Standard @BBL A1', post_process: ['/bin/false'] },
    filament: { type: 'filament', name: 'Quote PLA', from: 'User', inherits: 'Generic PLA @BBL A1' },
  })
  const { stdout } = await execFileAsync('docker', [
    'run',
    '-d',
    '--network',
    'host',
    '--read-only',
    '--tmpfs',
    '/tmp',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--memory',
    '3g',
    '-e',
    `STLQUEST_URL=http://127.0.0.1:${e2ePort}`,
    '-e',
    `STLQUEST_TOKEN=${token}`,
    '-e',
    'POLL_SECONDS=2',
    workerImage!,
  ])
  const container = stdout.trim()
  try {
    await expect.poll(() => storedEstimate('worker-benchmark'), { timeout: 240_000 }).toMatchObject({ status: 'done' })
    // The research measured 2,430 s and 24.89 g for this model with these presets.
    const estimate = (await storedEstimate('worker-benchmark'))!
    expect(Math.abs(estimate.seconds! - 2_430)).toBeLessThan(2_430 * 0.05)
    expect(Math.abs(estimate.grams! - 24.89)).toBeLessThan(24.89 * 0.05)
    expect(estimate.engineVersion).toBe('2.5.4')
  } finally {
    const { stdout: logs } = await execFileAsync('docker', ['logs', container])
    console.log(logs)
    await execFileAsync('docker', ['rm', '-f', container])
  }
})

/**
 * A filament printer of its own, so the preset bound to it estimates this print and no other spec's, a print of `model`
 * on it, and a new slicer worker token, which it returns.
 */
async function printToEstimate(page: Page, { printer, name, model }: { printer: string; name: string; model: Buffer }) {
  // A filament printer of its own, so the preset bound to it estimates this spec's print and no other spec's.
  await page.goto('/settings/printers')
  await page.getByRole('button', { name: 'Add printer', exact: true }).click()
  await page.getByRole('button', { name: 'Custom printer' }).click()
  const printerDialog = page.getByRole('dialog', { name: /printer/i })
  await printerDialog.getByRole('group', { name: 'Print type' }).getByRole('button', { name: 'Filament' }).click()
  await printerDialog.getByLabel('Name', { exact: true }).fill(printer)
  await page.getByRole('dialog', { name: printer }).getByRole('button', { name: 'Done' }).click()

  await page.goto('/')
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const upload = page.getByRole('dialog', { name: 'Add a print' })
  await upload.getByRole('button', { name: 'Upload files' }).click()
  await upload.locator('input[type=file]').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: model })
  await upload.getByLabel('Name').fill(name)
  const printType = upload.getByLabel(`Print type for ${name}`)
  if (await printType.count()) await choose(printType, 'Filament')
  await upload.getByRole('button', { name: 'Add 1 print' }).click()
  const card = page.locator(`button.card[data-request-name="${name}"]`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.click()
  const requestDialog = page.getByRole('dialog', { name })
  await requestDialog.getByRole('button', { name: 'Edit' }).click()
  await choose(requestDialog.getByRole('combobox', { name: 'Printer', exact: true }), printer)
  await requestDialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(requestDialog).toHaveCount(0)

  await page.goto('/settings/api')
  await page.getByRole('button', { name: 'New token' }).click()
  const tokenDialog = page.getByRole('dialog', { name: 'New API token' })
  await tokenDialog.getByLabel('Name').fill(`${printer} worker`)
  await tokenDialog.getByLabel('Access').click()
  await page.getByRole('option', { name: 'Slicer worker' }).click()
  await tokenDialog.getByRole('button', { name: 'Create token' }).click()
  const token = (await page
    .getByRole('dialog', { name: 'Copy your token' })
    .getByText(/^stlq_slicer_/)
    .textContent())!
  await page.getByRole('dialog', { name: 'Copy your token' }).getByRole('button', { name: 'Done' }).click()
  return token
}

async function choose(select: Locator, option: string) {
  await select.click()
  await select.page().getByRole('option', { name: option, exact: true }).click()
  await expect(select).toContainText(option)
}

type Profiles = Record<'machine' | 'process' | 'filament', Record<string, unknown>>

/** Approves a quoting preset bound to the named printer, as the operator's preset form will store one. */
async function seedQuotingPreset(printerName: string, profiles: Profiles) {
  const stored = {
    machine: canonicalProfile(JSON.stringify(profiles.machine))!,
    process: canonicalProfile(JSON.stringify(profiles.process))!,
    filament: canonicalProfile(JSON.stringify(profiles.filament))!,
  }
  const digest = crypto
    .createHash('sha256')
    .update(quotingPresetDigestInput({ engine: 'orcaslicer', profiles: stored }))
    .digest('hex')
  await inOwnerWorkspace(
    [
      "const printer=db.prepare('SELECT id FROM printers WHERE workspace_id=? AND name=?').get(workspace.id,input.printerName)",
      "if(!printer)throw new Error('no printer named '+input.printerName)",
      "db.prepare('INSERT INTO quoting_presets (workspace_id,id,position,name,printer_id,engine,machine_profile,process_profile,filament_profile,digest,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(workspace.id,crypto.randomUUID(),0,input.printerName+' preset',printer.id,'orcaslicer',input.stored.machine,input.stored.process,input.stored.filament,input.digest,Date.now(),Date.now())",
    ],
    { printerName, stored, digest },
  )
}

/** The estimate stored for the request named `requestName`, if there is one yet. */
async function storedEstimate(requestName: string) {
  const output = await inOwnerWorkspace(
    [
      "const row=db.prepare('SELECT e.status,e.seconds,e.grams,e.engine_version AS engineVersion,e.failure_code AS failureCode,e.failure_detail AS failureDetail FROM estimate_jobs e JOIN requests r ON r.workspace_id=e.workspace_id AND r.id=e.request_id WHERE e.workspace_id=? AND r.name=?').get(workspace.id,input.requestName)",
      'process.stdout.write(JSON.stringify(row??null))',
    ],
    { requestName },
  )
  return JSON.parse(output) as { status: string; seconds: number | null; grams: number | null; engineVersion: string | null } | null
}

/** Runs `lines` against the app's database with `db`, `workspace` (the one the owner has open), and `input` in scope. */
async function inOwnerWorkspace(lines: string[], input: unknown) {
  const script = [
    "const crypto=require('node:crypto');const path=require('node:path');const {DatabaseSync}=require('node:sqlite')",
    'const [dataDir,inputJson]=process.argv.slice(1);const input=JSON.parse(inputJson)',
    "const db=new DatabaseSync(path.join(dataDir,'stlquest.sqlite'));db.exec('PRAGMA busy_timeout=5000')",
    // Other specs may leave more workspaces behind; the page shows the one the owner's latest session has open.
    "const workspace=db.prepare('SELECT s.activeOrganizationId AS id FROM session s JOIN user u ON u.id=s.userId WHERE u.email=? AND s.activeOrganizationId IS NOT NULL ORDER BY s.updatedAt DESC LIMIT 1').get('owner@example.com')",
    "if(!workspace)throw new Error('the owner has no open workspace')",
    ...lines,
  ].join(';')
  const args = ['-e', script, path.join(e2eDataRoot, 'data'), JSON.stringify(input)]
  const { stdout } =
    process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER
      ? await execFileAsync('node', args)
      : await execFileAsync('docker', ['exec', e2eContainer('main'), 'node', ...args])
  return stdout
}
