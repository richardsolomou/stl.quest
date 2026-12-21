import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Locator, Page } from '@playwright/test'
import { benchmark, stl } from '../slicer-worker/fixtures'
import { quotingProfileName } from '../src/core/quotingPresets'
import { e2eContainer, e2eDataRoot, e2ePort } from './fixtures/environment'
import { boxStl } from './fixtures/stl'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const execFileAsync = promisify(execFile)

test('an operator connects a slicer worker and approves a preset, and the worker’s estimate shows on the request', async ({ page }) => {
  test.setTimeout(120_000)
  await enterAdminWorkspace(page)

  const model = boxStl('estimate-model', 20, 20, 10)
  const token = await printToEstimate(page, { printer: 'Estimate printer', name: 'estimate-model', model, worker: 'Estimate worker' })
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

// The worker image runs against this build when SLICER_WORKER_IMAGE names it: `docker build -t <name> slicer-worker`.
const workerImage = process.env.SLICER_WORKER_IMAGE

test('the slicer worker image estimates a print with its engine and posts the estimate', async ({ page }) => {
  test.skip(!workerImage, 'SLICER_WORKER_IMAGE names no slicer worker image')
  test.setTimeout(300_000)
  await enterAdminWorkspace(page)
  const token = await printToEstimate(page, {
    printer: 'Worker printer',
    name: 'worker-benchmark',
    model: stl(benchmark()),
    worker: 'Image worker',
  })
  await page.goto('/settings/slicer-estimates')
  await addQuotingPreset(page, 'Worker preset', 'Worker printer', engineProfiles)
  const container = await startWorker(token)
  try {
    await expect.poll(() => storedEstimate('worker-benchmark'), { timeout: 240_000 }).toMatchObject({ status: 'done' })
    // The research measured 2,430 s and 24.89 g for this model with these presets.
    const estimate = (await storedEstimate('worker-benchmark'))!
    expect(Math.abs(estimate.seconds! - 2_430)).toBeLessThan(2_430 * 0.05)
    expect(Math.abs(estimate.grams! - 24.89)).toBeLessThan(24.89 * 0.05)
    expect(estimate.engineVersion).toBe('2.5.4')
  } finally {
    await stopWorker(container)
  }
})

test('a proven preset prices a visitor’s public quote from the worker’s estimate, and the form says when it fell back', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await enterAdminWorkspace(page)
  const token = await printToEstimate(page, {
    printer: 'Quote printer',
    name: 'quote-proof',
    model: boxStl('quote-proof', 20, 20, 10),
    worker: 'Quote worker',
  })
  const worker = { authorization: `Bearer ${token}` }

  // The public form picks no printer, so it quotes with the first preset for any printer.
  await page.goto('/settings/slicer-estimates')
  const gate = page.getByTestId('slicer-quotes-gate')
  await expect(gate).toHaveAttribute('data-gate', 'no_preset')
  // With the worker image, the engine slices with the profiles an operator exports; without it, the test is the worker.
  await addQuotingPreset(
    page,
    'Public preset',
    'Any filament printer without its own preset',
    workerImage ? engineProfiles : defaultProfiles,
  )
  await expect(gate).toHaveAttribute('data-gate', 'few_prints')
  await expect(gate).toContainText('Public preset is compared with the geometry estimate on 0 of the 5 recorded prints')
  await atBothWidths(page, 'slicer-quotes-few-prints', gate)

  const plates: string[] = []
  try {
    // A print whose model was never measured has no geometry figure to compare with, so its plates count for nothing,
    // however close the preset landed on them.
    await copyUnmeasured('quote-proof', 'quote-unmeasured')
    plates.push(...(await recordPrintsOf('quote-unmeasured', 'Public preset', 5)))
    await page.reload()
    await expect(gate).toHaveAttribute('data-gate', 'few_prints')
    await expect(gate).toContainText('Public preset is compared with the geometry estimate on 0 of the 5 recorded prints')
    await expect(page.getByTestId('quoting-preset-accuracy')).toContainText('Measured on 5 recorded prints')
    // Four plates of the measured model pair up, one short of the floor.
    await expect.poll(() => modelVolume('quote-proof')).not.toBeNull()
    plates.push(...(await recordPrintsOf('quote-proof', 'Public preset', 4)))
    await page.reload()
    await expect(gate).toHaveAttribute('data-gate', 'few_prints')
    await expect(gate).toContainText('Public preset is compared with the geometry estimate on 4 of the 5 recorded prints')
    await atBothWidths(page, 'slicer-quotes-partly-compared', gate)

    // The fifth paired print, and the estimate landed on each.
    plates.push(...(await recordPrintsOf('quote-proof', 'Public preset', 1)))
    await page.reload()
    await expect(gate).toHaveAttribute('data-gate', 'ready')
    await expect(gate).toContainText('Public preset is ready')
    await page.getByRole('switch', { name: 'Price public quotes from slicer estimates' }).click()
    await expect(autosaveStatus(page)).toHaveText('Saved')
    await expect(gate).toContainText('Public preset prices public quotes')
    await atBothWidths(page, 'slicer-quotes-on', gate)

    // The form quotes from saved rates only, so the workspace prices its work and opens the form with prices.
    await page.goto('/settings/pricing')
    // Another spec may have saved a rate already, so change it to be sure the pricing is saved.
    const labour = page.getByLabel(/^Labour \(/)
    await labour.fill((await labour.inputValue()) === '18' ? '19' : '18')
    await expect(autosaveStatus(page)).toHaveText('Saved')
    await page.getByRole('link', { name: 'Request form', exact: true }).click()
    await switchOn(page.getByRole('switch', { name: 'Open the page' }))
    await switchOn(page.getByRole('switch', { name: 'Show prices' }))
    await expect(autosaveStatus(page)).toHaveText('Saved')
    // The header may still read Saved from the rates, so read the form's settings back as stored.
    await expect(async () => {
      await page.reload()
      for (const name of ['Open the page', 'Show prices'])
        await expect(page.getByRole('switch', { name })).toHaveAttribute('aria-checked', 'true', { timeout: 2_000 })
    }).toPass()
    const link = (await page.getByText(/\/r\//).first().textContent())!.trim()

    // Earlier specs' visitors reach this server through the same proxy address and may still hold its share of uploads.
    await expireGuestUploads()
    const visitor = await browser.newContext()
    try {
      // The header may still read Saved from an earlier change, so wait for the page itself.
      await expect.poll(async () => (await visitor.request.get(link)).status()).toBe(200)
      const form = await visitor.newPage()
      await form.goto(link)
      const printType = form.getByRole('group', { name: 'Print type' })
      if (await printType.count()) await printType.getByRole('button', { name: 'Filament' }).click()
      const model = boxStl('visitor-part', 30, 20, 10)
      await form.locator('#public-request-model').setInputFiles({ name: 'visitor-part.stl', mimeType: 'model/stl', buffer: model })
      const estimate = form.getByRole('region', { name: 'Estimate' })
      await expect(form.getByTestId('public-quote-slicing')).toHaveText('Slicing your model for a closer price…')
      await atBothWidths(form, 'public-quote-slicing')

      // The worker takes the visitor's upload ahead of any request and estimates it as uploaded, within the form's wait.
      const source = estimate.getByTestId('public-quote-source')
      if (workerImage) {
        const container = await startWorker(token)
        try {
          await expect(source).toHaveAttribute('data-source', 'slicer', { timeout: 70_000 })
        } finally {
          await stopWorker(container)
        }
      } else {
        const job = await claim(page, worker)
        expect(job.id).toMatch(/^guest-/)
        expect(job.preset.name).toBe('Public preset')
        expect(Buffer.from(await (await page.request.get(job.model.url, { headers: worker })).body()).equals(model)).toBe(true)
        const stored = await page.request.post(`/api/v1/estimate-jobs/${job.id}/result`, {
          headers: worker,
          data: { seconds: 5400, grams: 30, engineVersion: '2.3.1', presetDigest: job.preset.digest },
        })
        expect(stored.status()).toBe(200)
        await expect(source).toHaveAttribute('data-source', 'slicer')
      }
      await expect(source).toHaveText('Priced from a slicer estimate of your model.')
      await expect(estimate.getByTestId('public-quote-total')).toBeVisible()
      await atBothWidths(form, 'public-quote-slicer')

      // A model the worker cannot estimate is priced from its size and shape, and the form says so.
      await form.locator('#public-request-model').setInputFiles({
        name: 'visitor-other.stl',
        mimeType: 'model/stl',
        buffer: boxStl('visitor-other', 40, 20, 10),
      })
      await expect(form.getByTestId('public-quote-slicing')).toBeVisible()
      const failed = await claim(page, worker)
      expect(failed.id).toMatch(/^guest-/)
      expect(
        (
          await page.request.post(`/api/v1/estimate-jobs/${failed.id}/failure`, { headers: worker, data: { code: 'engine_error' } })
        ).status(),
      ).toBe(200)
      await expect(source).toHaveAttribute('data-source', 'slicer_unavailable')
      await expect(source).toHaveText('Priced from your model’s size and shape, as no slicer estimate of it was ready.')
      await expect(estimate.getByTestId('public-quote-total')).toBeVisible()
      await atBothWidths(form, 'public-quote-geometry-fallback')
    } finally {
      await visitor.close()
    }

    // Other specs share the workspace: close the form, turn slicer quotes off, and archive the preset again.
    await switchOff(page.getByRole('switch', { name: 'Open the page' }))
    await expect.poll(async () => (await page.request.get(link)).status()).toBe(404)
    await page.goto('/settings/slicer-estimates')
    await page.getByRole('switch', { name: 'Price public quotes from slicer estimates' }).click()
    await expect(autosaveStatus(page)).toHaveText('Saved')
    await page.locator('[data-quoting-presets]').getByRole('button', { name: 'Edit Public preset' }).click()
    await page.getByRole('dialog', { name: 'Public preset' }).getByRole('button', { name: 'Archive' }).click()
    await expect(page.getByRole('dialog', { name: 'Public preset' })).toHaveCount(0)
    await expect(gate).toHaveAttribute('data-gate', 'no_preset')
  } finally {
    await inOwnerWorkspace(
      [
        "const remove=db.prepare('DELETE FROM plates WHERE workspace_id=? AND id=?')",
        'for(const id of input.plates)remove.run(workspace.id,id)',
        "const copy=db.prepare('SELECT id FROM requests WHERE workspace_id=? AND name=?').get(workspace.id,'quote-unmeasured')",
        "if(copy){db.prepare('DELETE FROM estimate_jobs WHERE workspace_id=? AND request_id=?').run(workspace.id,copy.id);db.prepare('DELETE FROM requests WHERE workspace_id=? AND id=?').run(workspace.id,copy.id)}",
      ],
      { plates },
    )
  }
})

/**
 * A filament printer of its own, so the preset bound to it estimates this print and no other spec's, a print of `model`
 * on it, and a new slicer worker token named `worker`, which it returns.
 */
async function printToEstimate(
  page: Page,
  { printer, name, model, worker }: { printer: string; name: string; model: Buffer; worker: string },
) {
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
  await tokenDialog.getByLabel('Name').fill(worker)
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

const defaultProfiles: Profiles = { machine: { printer_model: 'E2E' }, process: { layer_height: '0.2' }, filament: {} }

/** As an operator exports them from the engine: named for themselves, inheriting the engine's own presets. */
const engineProfiles: Profiles = {
  machine: { type: 'machine', name: 'Quote A1', from: 'User', inherits: 'Bambu Lab A1 0.4 nozzle' },
  process: { type: 'process', name: 'Quote 0.20', from: 'User', inherits: '0.20mm Standard @BBL A1', post_process: ['/bin/false'] },
  filament: { type: 'filament', name: 'Quote PLA', from: 'User', inherits: 'Generic PLA @BBL A1' },
}

/** Runs the worker image against this build with `token`, under the limits the deploy guide gives it. */
async function startWorker(token: string) {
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
  return stdout.trim()
}

async function stopWorker(container: string) {
  const { stdout: logs } = await execFileAsync('docker', ['logs', container])
  console.log(logs)
  await execFileAsync('docker', ['rm', '-f', container])
}

/** Adds a quoting preset through Settings with the three profiles an operator exports from their slicer. */
async function addQuotingPreset(page: Page, name: string, printerName: string, profiles: Profiles = defaultProfiles) {
  await page.getByRole('button', { name: 'Add preset', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New preset' })
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  const named = page.getByRole('dialog', { name })
  await choose(named.getByRole('combobox', { name: 'Printer', exact: true }), printerName)
  for (const [kind, profile] of Object.entries(profiles)) {
    await named.locator(`#quoting-preset-${kind}`).setInputFiles({
      name: `${kind}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(profile)),
    })
    // The form names a loaded profile by its own name, as the engine exported it, or says it is loaded.
    await expect(named.getByTestId(`quoting-preset-${kind}-state`)).toHaveText(quotingProfileName(JSON.stringify(profile)) ?? 'Loaded')
  }
  await named.getByRole('button', { name: 'Done' }).click()
  await expect(named).toHaveCount(0)
}

type Claim = { id: string; model: { url: string }; preset: { name: string; digest: string } }

/** The work the slicer worker holding `headers` claims next. */
async function claim(page: Page, headers: Record<string, string>) {
  const claimed = await page.request.post('/api/v1/estimate-jobs', { headers })
  expect(claimed.status()).toBe(201)
  return (await claimed.json()) as Claim
}

async function switchOn(control: Locator) {
  if ((await control.getAttribute('aria-checked')) !== 'true') await control.click()
  await expect(control).toHaveAttribute('aria-checked', 'true')
}

async function switchOff(control: Locator) {
  if ((await control.getAttribute('aria-checked')) === 'true') await control.click()
  await expect(control).toHaveAttribute('aria-checked', 'false')
}

/**
 * Checks the page fits a phone's width as well as the desktop's, and saves both for inspection with
 * CAPTURE_E2E_SCREENSHOTS=1.
 */
async function atBothWidths(page: Page, name: string, focus?: Locator) {
  const desktop = page.viewportSize()!
  await focus?.scrollIntoViewIfNeeded()
  await screenshot(page, `${name}-desktop`)
  await page.setViewportSize({ width: 390, height: 844 })
  await focus?.scrollIntoViewIfNeeded()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await screenshot(page, `${name}-phone`)
  await page.setViewportSize(desktop)
}

async function screenshot(page: Page, name: string) {
  if (process.env.CAPTURE_E2E_SCREENSHOTS !== '1') return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: true })
}

function autosaveStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: /Sav/ })
}

/** Lets every visitor upload the owner's workspace holds expire, as hours passing would, so a new visitor has its share. */
async function expireGuestUploads() {
  await inOwnerWorkspace(
    ["db.prepare('UPDATE guest_uploads SET expires_at=? WHERE workspace_id=? AND expires_at>?').run(Date.now()-1,workspace.id,Date.now())"],
    {},
  )
}

/**
 * Records `prints` plates of the request named `requestName`, on its printer and of the model it has now, each taking
 * 40.5 minutes and 24.9 g, and the estimate `presetName` made of it landing on exactly those figures, as a preset proven
 * on recorded prints has. The estimate is of the request's current model, so a worker would not estimate it again, and
 * the plates are stored as a release that verifies model revisions stores them. Returns their IDs.
 */
async function recordPrintsOf(requestName: string, presetName: string, prints: number) {
  const output = await inOwnerWorkspace(
    [
      "const request=db.prepare('SELECT id,printer_id AS printerId,file_path AS filePath,model_revision AS revision FROM requests WHERE workspace_id=? AND name=?').get(workspace.id,input.requestName)",
      "const preset=db.prepare('SELECT id,digest FROM quoting_presets WHERE workspace_id=? AND name=? AND archived_at IS NULL').get(workspace.id,input.presetName)",
      'const now=Date.now()',
      "db.prepare('DELETE FROM estimate_jobs WHERE workspace_id=? AND request_id=?').run(workspace.id,request.id)",
      "db.prepare(\"INSERT INTO estimate_jobs (workspace_id,id,request_id,preset_id,preset_digest,model_path,model_revision,status,attempts,claimed_at,lease_expires_at,seconds,grams,engine_version,completed_at) VALUES (?,?,?,?,?,?,?,'done',1,?,?,2430,24.9,'2.3.1',?)\").run(workspace.id,crypto.randomUUID(),request.id,preset.id,preset.digest,request.filePath,request.revision,now,now,now)",
      "let number=db.prepare('SELECT COALESCE(MAX(number),0) AS top FROM plates WHERE workspace_id=?').get(workspace.id).top",
      "const plate=db.prepare(\"INSERT INTO plates (id,workspace_id,number,printer_id,source,method,unit,minutes,other_amount,recorded_at,created_at,updated_at) VALUES (?,?,?,?,'totals','measured','g',40.5,0,?,?,?)\")",
      "const item=db.prepare('INSERT INTO plate_items (workspace_id,plate_id,request_id,copies,amount,minutes,model_revision,model_revision_verified) VALUES (?,?,?,1,24.9,40.5,?,1)')",
      'const ids=[]',
      'for(let i=0;i<input.prints;i++){const id=crypto.randomUUID();plate.run(id,workspace.id,++number,request.printerId,now,now,now);item.run(workspace.id,id,request.id,request.revision);ids.push(id)}',
      'process.stdout.write(JSON.stringify(ids))',
    ],
    { requestName, presetName, prints },
  )
  return JSON.parse(output) as string[]
}

/**
 * Copies the request named `from` as `name`, with the same model file and printer but no measurements, as a model the
 * asset worker never measured: the geometry estimate has no figure for it.
 */
async function copyUnmeasured(from: string, name: string) {
  await inOwnerWorkspace(
    [
      "const columns=db.prepare('PRAGMA table_info(requests)').all().map((column)=>column.name)",
      "const source=db.prepare('SELECT * FROM requests WHERE workspace_id=? AND name=?').get(workspace.id,input.from)",
      "const top=db.prepare('SELECT COALESCE(MAX(number),0) AS top FROM requests WHERE workspace_id=?').get(workspace.id).top",
      "const unmeasured=['model_width_mm','model_depth_mm','model_height_mm','model_volume_mm3','model_surface_area_mm2']",
      'const row={...source,id:crypto.randomUUID(),name:input.name,number:top+1,tracking_token:crypto.randomUUID(),confirmation_token_hash:null,...Object.fromEntries(unmeasured.map((column)=>[column,null]))}',
      "db.prepare(`INSERT INTO requests (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...columns.map((column)=>row[column]))",
    ],
    { from, name },
  )
}

/** The model volume the asset worker measured for the request named `requestName`, once it has. */
async function modelVolume(requestName: string) {
  const output = await inOwnerWorkspace(
    [
      "const row=db.prepare('SELECT model_volume_mm3 AS volume FROM requests WHERE workspace_id=? AND name=?').get(workspace.id,input.requestName)",
      'process.stdout.write(JSON.stringify(row?.volume??null))',
    ],
    { requestName },
  )
  return JSON.parse(output) as number | null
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
