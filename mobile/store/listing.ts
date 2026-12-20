// What the store graphics show: the devices each store asks for, and the scenes captured on each, with the caption
// from the listing copy in ../store.config.json.
import type { Page } from '@playwright/test'

export type Layout = 'phone' | 'tablet'

// `canvas` is the delivered image in CSS pixels at `scale`, so canvas × scale is the exact pixel size the store asks
// for. `screen` is where the app capture sits on it; the capture is taken at the screen's size divided by `zoom`, so a
// zoom below 1 shows more of the app than the screen has room for at 1:1. In portrait the screen starts below the
// caption, never above `screen.top`, and runs off the bottom edge; a taller caption crops the bottom of the capture.
export type Device = {
  id: string
  store: 'App Store' | 'Google Play'
  label: string
  layout: Layout
  orientation: 'portrait' | 'landscape'
  canvas: { width: number; height: number }
  scale: number
  screen: { left: number; top: number; width: number; height: number }
  zoom: number
}

export const devices: Device[] = [
  {
    id: 'ios-iphone-6.9',
    store: 'App Store',
    label: 'iPhone 6.9" (1320 × 2868)',
    layout: 'phone',
    orientation: 'portrait',
    canvas: { width: 440, height: 956 },
    scale: 3,
    screen: { left: 34, top: 190, width: 372, height: 790 },
    zoom: 0.93,
  },
  {
    id: 'ios-ipad-13',
    store: 'App Store',
    label: 'iPad 13" (2064 × 2752)',
    layout: 'tablet',
    orientation: 'portrait',
    canvas: { width: 1032, height: 1376 },
    scale: 2,
    screen: { left: 76, top: 300, width: 880, height: 1110 },
    zoom: 0.84,
  },
  {
    id: 'android-phone',
    store: 'Google Play',
    label: 'Android phone (1080 × 1920)',
    layout: 'phone',
    orientation: 'portrait',
    canvas: { width: 432, height: 768 },
    scale: 2.5,
    screen: { left: 36, top: 170, width: 360, height: 618 },
    zoom: 0.92,
  },
  {
    id: 'android-tablet-7',
    store: 'Google Play',
    label: 'Android 7" tablet (1920 × 1200)',
    layout: 'tablet',
    orientation: 'landscape',
    canvas: { width: 1280, height: 800 },
    scale: 1.5,
    screen: { left: 432, top: 64, width: 800, height: 776 },
    zoom: 0.73,
  },
  {
    id: 'android-tablet-10',
    store: 'Google Play',
    label: 'Android 10" tablet (2560 × 1600)',
    layout: 'tablet',
    orientation: 'landscape',
    canvas: { width: 1280, height: 800 },
    scale: 2,
    screen: { left: 432, top: 64, width: 800, height: 776 },
    zoom: 0.73,
  },
]

// Stage colours from docs/landing/DESIGN.md, night variants, since every frame sits on thermal ink.
export const ink = {
  ground: '#17181a',
  deep: '#0b0c0d',
  bone: '#f2f1ec',
  graphite: '#a2a8ad',
  rule: '#33383d',
  mark: '#e89a3c',
  red: '#ff6447',
  queue: '#858b90',
  upNext: '#5b8ff0',
  printing: '#f2ad25',
  finishing: '#a57ee8',
  ready: '#4cb873',
}

export type Scene = {
  id: string
  kicker: string
  colour: string
  title: string
  body: string
  capture: (page: Page, layout: Layout) => Promise<void>
}

const zone = (page: Page, status: string) => page.locator(`.zone[data-status="${status}"]`)

// Phones show one board zone at a time behind a row of stage tabs; tablets wide enough for the three-column board
// show every zone at once.
async function showZone(page: Page, layout: Layout, tab: RegExp) {
  await page.goto('/')
  await zone(page, 'todo').locator('.card').first().waitFor()
  if (layout === 'phone') await page.getByRole('button', { name: tab }).first().click()
}

// Captions are the listing's own claims (promoText and description in ../store.config.json), cut to a headline and one
// line.
export const scenes: Scene[] = [
  {
    id: 'plan',
    kicker: 'Up next',
    colour: ink.upNext,
    title: 'Plan the queue',
    body: 'Order every print by what fires next.',
    capture: async (page, layout) => showZone(page, layout, /^up next/i),
  },
  {
    id: 'requests',
    kicker: 'Queue',
    colour: ink.queue,
    title: 'Take print requests',
    body: 'Requesters send a model file or a link to one.',
    capture: async (page, layout) => {
      await showZone(page, layout, /^queue/i)
      // The phone board opens on the queue; on a tablet the queue shares the board, so show the intake itself.
      if (layout === 'tablet') {
        await page.getByRole('button', { name: /^add a print$/i }).click()
        await page.getByRole('dialog').waitFor()
      }
    },
  },
  {
    id: 'match',
    kicker: 'Start on',
    colour: ink.red,
    title: 'Match jobs to printers',
    body: 'Start each job on a resin or filament printer that can make it.',
    capture: async (page, layout) => {
      await showZone(page, layout, /^up next/i)
      await zone(page, 'up_next').getByRole('button', { name: 'Start printing', exact: true }).first().click()
      await page.getByRole('menuitem').first().waitFor()
    },
  },
  {
    id: 'quote',
    kicker: 'Estimate',
    colour: ink.ready,
    title: 'Quote from real costs',
    body: 'Price jobs from your material, machine and labour costs.',
    capture: async (page, layout) => {
      await showZone(page, layout, /^queue/i)
      await zone(page, 'todo').locator('.card').first().click()
      const cost = page.getByRole('dialog').getByText('Estimated cost')
      await cost.waitFor()
      // Phones stack the model above the details; scroll the sheet so the estimate and costs are in view.
      if (layout === 'phone') await cost.evaluate((row) => row.scrollIntoView({ block: 'center' }))
    },
  },
  {
    id: 'track',
    kicker: 'Printing',
    colour: ink.printing,
    title: 'Track every copy',
    body: 'Follow each copy from the queue to pickup.',
    capture: async (page, layout) => {
      await showZone(page, layout, /^printing/i)
      // Each board column scrolls on its own. On a tablet, scroll the printers column down to the idle printers and
      // their next prints, and the queue column to the queue, so this board differs from the first screenshot's.
      if (layout === 'tablet')
        await page
          .locator('[data-station]')
          .first()
          .evaluate((station) => {
            let column = station.parentElement
            while (column && column.scrollHeight <= column.clientHeight + 1) column = column.parentElement
            if (column) column.scrollTop = 640
            const upNext = document.querySelector<HTMLElement>('.zone[data-status="up_next"] .column-body')
            if (upNext) upNext.scrollTop = upNext.scrollHeight
          })
    },
  },
  {
    id: 'fleet',
    kicker: 'Printers',
    colour: ink.finishing,
    title: 'Your fleet in one place',
    body: 'Keep printers, materials and equipment together.',
    capture: async (page) => {
      await page.goto('/settings/printers')
      await page.getByRole('heading', { name: /^printers$/i }).waitFor()
    },
  },
]

// Short lines for the promo images, from the listing's subtitle and promoText.
export const promo = {
  subtitle: '3D-print request queue',
  line: 'Take print requests, plan the queue, quote jobs from real costs and track every copy to pickup.',
}
