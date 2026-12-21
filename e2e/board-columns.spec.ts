import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { enterAdminWorkspace } from './fixtures/workspace'

const captureScreenshots = process.env.CAPTURE_E2E_SCREENSHOTS === '1'
const stages = ['todo', 'up_next', 'in_progress', 'post_processing', 'done']

const zone = (page: Page, status: string) => page.locator(`.column-lane[data-status="${status}"]`)

test('lays every stage out side by side on a desktop board, scrolls when they do not fit, and swipes lanes below 1200px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 })
  await enterAdminWorkspace(page)
  await expect(zone(page, 'up_next')).toHaveAttribute('data-layout', 'next')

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
  await expect(zone(page, 'up_next')).toHaveAttribute('data-layout', 'next')
  await screenshot(page, 'board-columns-laptop')

  // Below 1200px of board the stages go back to one swipeable lane each, with up next as its rail of tickets.
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(zone(page, 'up_next')).toHaveAttribute('data-layout', 'rail')
  const ready = (await zone(page, 'done').boundingBox())!
  expect(ready.x).toBeGreaterThan(1100)
  await screenshot(page, 'board-columns-lanes')
})

async function screenshot(page: Page, name: string) {
  if (!captureScreenshots) return
  await page.waitForTimeout(400)
  const directory = path.join(process.cwd(), 'test-results/manual-inspection')
  await fs.mkdir(directory, { recursive: true })
  await page.screenshot({ path: path.join(directory, `${name}.png`) })
}
