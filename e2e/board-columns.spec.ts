import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { boxStl } from './fixtures/stl'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'
const stages = ['todo', 'up_next', 'in_progress', 'post_processing', 'done']

const next = 'board-columns-next'

const zone = (page: Page, status: string) => page.locator(`.column-lane[data-status="${status}"]`)
const upNextCard = (page: Page) => zone(page, 'up_next').locator(`button.card[data-request-name="${next}"]`)

test('lays every stage out side by side on a desktop board, scrolls when they do not fit, and swipes lanes below 1200px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 })
  await enterAdminWorkspace(page)
  await addToUpNext(page)
  // On the desktop board up next is a list whose first row fires next, with its name in the row's plain face.
  await expect(upNextCard(page)).toContainText('Fires next')
  expect(await upNextCard(page).innerText()).toContain(next)

  // The five stages read left to right in stage order on one row, all inside the viewport, with printing the widest.
  const boxes = await Promise.all(stages.map(async (status) => (await zone(page, status).boundingBox())!))
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.y - boxes[0].y)).toBeLessThan(2)
    expect(box.x + box.width).toBeLessThanOrEqual(1920)
    if (index > 0) expect(box.x).toBeGreaterThanOrEqual(boxes[index - 1].x + boxes[index - 1].width)
  }
  const printing = boxes[2].width
  for (const [index, box] of boxes.entries()) if (index !== 2) expect(printing).toBeGreaterThan(box.width * 1.3)
  // Every stage keeps its width, empty or not, so the board's shape never shifts as stages fill.
  const others = boxes.filter((_, index) => index !== 2).map(({ width }) => width)
  expect(Math.max(...others) - Math.min(...others)).toBeLessThan(2)
  await expect(page.locator('.board > nav')).toBeHidden()
  await screenshot(page, 'board-columns-desktop')

  // A laptop board keeps every column at its readable minimum and scrolls sideways to the rest.
  await page.setViewportSize({ width: 1440, height: 900 })
  const queue = (await zone(page, 'todo').boundingBox())!
  expect(queue.width).toBeGreaterThanOrEqual(16 * 18 - 1)
  expect(await zone(page, 'todo').evaluate((lane) => lane.parentElement!.scrollWidth > lane.parentElement!.clientWidth)).toBe(true)
  const narrowed = await Promise.all(stages.map(async (status) => (await zone(page, status).boundingBox())!))
  for (const box of narrowed) expect(Math.abs(box.y - narrowed[0].y)).toBeLessThan(2)
  // A sideways wheel over the board, as a trackpad sends, scrolls it to Ready.
  await page.mouse.move(700, 600)
  await page.mouse.wheel(2000, 0)
  await expect
    .poll(async () => (await zone(page, 'done').boundingBox())!.x + (await zone(page, 'done').boundingBox())!.width)
    .toBeLessThanOrEqual(1440)
  await zone(page, 'todo').evaluate((lane) => lane.parentElement!.scrollTo({ left: 0 }))
  await screenshot(page, 'board-columns-laptop')

  // Below 1200px of board the stages go back to one swipeable lane each, indexed by the stage jump bar.
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(page.locator('.board > nav')).toBeVisible()
  // The narrow lane hangs up next as a rail whose lead ticket sets its name in the uppercase display face.
  await expect.poll(() => upNextCard(page).innerText()).toContain(next.toUpperCase())
  const ready = (await zone(page, 'done').boundingBox())!
  expect(ready.x).toBeGreaterThan(1100)
  await screenshot(page, 'board-columns-lanes')

  // The two layouts meet at exactly 1200px, so a fractional board width just under it, as browser zoom gives, still swipes
  // lanes rather than falling between them.
  const lanes = zone(page, 'todo').locator('xpath=..')
  await page.locator('.board').evaluate((board: HTMLElement) => {
    board.style.flex = 'none'
    board.style.width = '1199.5px'
  })
  await expect.poll(() => lanes.evaluate((grid) => getComputedStyle(grid).gridAutoFlow)).toBe('column')
  expect(await lanes.evaluate((grid) => getComputedStyle(grid).overflowX)).toBe('auto')
  await expect(page.locator('.board > nav')).toBeVisible()
  await screenshot(page, 'board-columns-just-under-1200')
  await page.locator('.board').evaluate((board: HTMLElement) => board.removeAttribute('style'))

  await upNextCard(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page
    .getByRole('alertdialog', { name: `Delete 1 copy of “${next}”?` })
    .getByRole('button', { name: 'Delete copy' })
    .click()
  await expect(upNextCard(page)).toHaveCount(0)
})

test('sets printer stations two-up once the printing column is 30rem wide', async ({ page }) => {
  // The spec adds its own two printers, since the shared workspace may start with none or one.
  const printers = ['Board columns two-up A', 'Board columns two-up B']
  await page.setViewportSize({ width: 2560, height: 900 })
  await enterAdminWorkspace(page)
  await page.goto('/settings/printers')
  try {
    await checkTwoUp(page, printers)
  } finally {
    // The specs after this one share the server and expect its printers unchanged.
    await page.goto('/settings/printers')
    for (const printer of printers) {
      const edit = page.getByRole('button', { name: `Edit ${printer}` })
      if (!(await edit.count())) continue
      await edit.click()
      await page.getByRole('dialog', { name: printer }).getByRole('button', { name: 'Archive', exact: true }).click()
      await page
        .getByRole('alertdialog', { name: `Archive “${printer}”?` })
        .getByRole('button', { name: 'Archive printer' })
        .click()
      await expect(edit).toHaveCount(0)
    }
  }
})

async function checkTwoUp(page: Page, printers: string[]) {
  for (const printer of printers) {
    await page.getByRole('button', { name: 'Add printer', exact: true }).click()
    await page.getByRole('button', { name: 'Custom printer' }).click()
    await page
      .getByRole('dialog', { name: /printer/i })
      .getByLabel('Name', { exact: true })
      .fill(printer)
    await page.getByRole('dialog', { name: printer }).getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('button', { name: `Edit ${printer}` })).toBeVisible()
  }

  await page.goto('/')
  const station = (printer: string) =>
    zone(page, 'in_progress')
      .locator('[data-station]')
      .filter({ has: page.getByRole('heading', { name: printer, exact: true }) })
  for (const printer of printers) await expect(station(printer)).toBeVisible()
  // The first two stations, whichever printers they are, share a row when the grid is two-up.
  const stations = zone(page, 'in_progress').locator('[data-station]')
  const rows = async () => {
    const [first, second] = await Promise.all([stations.nth(0).boundingBox(), stations.nth(1).boundingBox()])
    return Math.abs(first!.y - second!.y) < 2 ? 'two-up' : 'stacked'
  }
  // At 2560 the printing column is wider than 30rem, so stations share rows.
  expect((await zone(page, 'in_progress').boundingBox())!.width).toBeGreaterThan(30 * 18)
  await expect.poll(rows).toBe('two-up')
  await screenshot(page, 'board-columns-two-up')
  // At 1920 it is narrower than 30rem, so they stack.
  await page.setViewportSize({ width: 1920, height: 900 })
  expect((await zone(page, 'in_progress').boundingBox())!.width).toBeLessThan(30 * 18)
  await expect.poll(rows).toBe('stacked')
  await screenshot(page, 'board-columns-stacked-stations')
}

/** Adds a print and drags it from the queue to up next. */
async function addToUpNext(page: Page) {
  await page.getByRole('region', { name: 'Board filters' }).getByRole('button', { name: 'Add a print' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a print' })
  await dialog.getByRole('button', { name: 'Upload files' }).click()
  await dialog.locator('input[type=file]').setInputFiles({ name: `${next}.stl`, mimeType: 'model/stl', buffer: boxStl(next, 8, 8, 8) })
  await dialog.getByLabel('Name').fill(next)
  await dialog.getByRole('button', { name: 'Add 1 print' }).click()
  const queued = zone(page, 'todo').locator(`button.card[data-request-name="${next}"]`)
  await expect(queued).toBeVisible({ timeout: 30_000 })
  const target = zone(page, 'up_next').locator('.column-body')
  const box = (await target.boundingBox())!
  await queued.dragTo(target, { targetPosition: { x: box.width / 2, y: box.height / 2 } })
  await expect(upNextCard(page)).toBeVisible()
}

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`) })
}
