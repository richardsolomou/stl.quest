// Regenerates every store listing graphic under mobile/store/. See README.md here for the setup it needs.
//
//   node mobile/store/render.ts                 capture the running app, then composite every graphic
//   node mobile/store/render.ts --compose-only  composite again from the last capture in .capture/store/raw
//
// Captures go to the ignored .capture/store/; only the finished graphics land in this folder.
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { devices, scenes, type Device } from './listing.ts'
import { addOpaqueAlpha, pngInfo } from './png.ts'
import { contactSheet, featureGraphic, openGraph, playIcon, screenshotFrame, square } from './templates.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const work = path.resolve(here, '../../.capture/store')
const raw = path.join(work, 'raw')
const baseURL = process.env.BASE ?? 'http://localhost:3000'
const email = process.env.DEMO_EMAIL ?? 'power@stl.quest'
const password = process.env.DEMO_PASSWORD ?? 'preview-preview-preview'
const composeOnly = process.argv.includes('--compose-only')

const rawFile = (group: string, name: string) => path.join(raw, group, `${name}.png`)
const output = (...parts: string[]) => path.join(here, ...parts)
const fileUrl = (file: string) => pathToFileURL(file).href

// Waits for the page to stop fetching and for the fonts and on-screen images to finish, then for animations to come to
// rest. Lazy images below the fold never load, so only images in the viewport count, and none is waited on for long.
async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined)
  await page.evaluate(async () => {
    await document.fonts.ready
    const onScreen = [...document.images].filter((image) => {
      const box = image.getBoundingClientRect()
      return box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth
    })
    const loaded = (image: HTMLImageElement) =>
      image.complete ? Promise.resolve() : new Promise((done) => image.addEventListener('load', done, { once: true }))
    await Promise.race([Promise.all(onScreen.map(loaded)), new Promise((done) => setTimeout(done, 5_000))])
  })
  await page.waitForTimeout(900)
}

async function signIn(browser: Browser) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  await page.goto('/sign-in')
  await page.getByLabel(/email/i).first().fill(email)
  await page
    .getByLabel(/password/i)
    .first()
    .fill(password)
  await page
    .getByRole('button', { name: /sign in/i })
    .first()
    .click()
  await page.locator('.zone[data-status="todo"] .card').first().waitFor({ timeout: 30_000 })
  // A print farm that has run for weeks is past onboarding. Skip each open quest through the quest list, the way a
  // person would, so the floating quest launcher hides itself.
  const launcher = page.locator('button[aria-label^="STL Quest, "]')
  if (await launcher.isVisible()) {
    await launcher.click()
    const skip = page.locator('button[aria-label^="Skip "]')
    while (
      await skip
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await skip.first().click()
      await page.waitForTimeout(400)
    }
    await page.keyboard.press('Escape')
  }
  const state = await context.storageState()
  await context.close()
  return state
}

type State = Awaited<ReturnType<BrowserContext['storageState']>>

async function captureDevice(browser: Browser, state: State, device: Device) {
  const viewport = { width: Math.round(device.screen.width / device.zoom), height: Math.round(device.screen.height / device.zoom) }
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport,
    deviceScaleFactor: device.scale * device.zoom,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  fs.mkdirSync(path.join(raw, device.id), { recursive: true })
  for (const scene of scenes) {
    await scene.capture(page, device.layout)
    await settle(page)
    await page.screenshot({ path: rawFile(device.id, scene.id) })
    console.log(`  captured ${device.id}/${scene.id}`)
  }
  await context.close()
}

// The wide board the promo images crop from, at a laptop size.
async function capturePromo(browser: Browser, state: State) {
  const context = await browser.newContext({ baseURL, storageState: state, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.goto('/')
  await page.locator('.zone[data-status="todo"] .card').first().waitFor()
  await settle(page)
  fs.mkdirSync(path.join(raw, 'promo'), { recursive: true })
  await page.screenshot({ path: rawFile('promo', 'board') })
  await context.close()
}

type Expected = { width: number; height: number; alpha: boolean }

async function render(browser: Browser, html: string, name: string, size: { width: number; height: number; scale: number }, file: string) {
  const htmlFile = path.join(work, 'html', `${name}.html`)
  fs.mkdirSync(path.dirname(htmlFile), { recursive: true })
  fs.writeFileSync(htmlFile, html)
  const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale })
  await page.goto(fileUrl(htmlFile))
  await settle(page)
  // A missing or unreadable capture still renders a frame of the right size, so stop before it overwrites a good one.
  const broken = await page.evaluate(() => [...document.images].filter((image) => image.naturalWidth === 0).map((image) => image.src))
  if (broken.length) throw new Error(`${name}: images failed to load: ${broken.join(', ')}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  await page.screenshot({ path: file })
  await page.close()
}

function check(file: string, expected: Expected) {
  const info = pngInfo(fs.readFileSync(file))
  if (info.width !== expected.width || info.height !== expected.height || info.alpha !== expected.alpha)
    throw new Error(`${file} is ${info.width}×${info.height} alpha=${info.alpha}, expected ${JSON.stringify(expected)}`)
  return `${path.relative(path.resolve(here, '../..'), file)}  ${info.width}×${info.height}${info.alpha ? ' RGBA' : ' RGB'}`
}

async function compose(browser: Browser) {
  const written: string[] = []
  const sheet: { title: string; images: { file: string; label: string }[] }[] = []
  for (const device of devices) {
    const images = []
    for (const [index, scene] of scenes.entries()) {
      const file = output('screenshots', device.id, `${String(index + 1).padStart(2, '0')}-${scene.id}.png`)
      const html = screenshotFrame(device, scene, fileUrl(rawFile(device.id, scene.id)))
      await render(browser, html, `${device.id}-${scene.id}`, { ...device.canvas, scale: device.scale }, file)
      const width = Math.round(device.canvas.width * device.scale)
      const height = Math.round(device.canvas.height * device.scale)
      written.push(check(file, { width, height, alpha: false }))
      images.push({ file: fileUrl(file), label: path.basename(file) })
    }
    sheet.push({ title: `${device.store} · ${device.label}`, images })
  }

  const board = fileUrl(rawFile('promo', 'board'))
  const feature = output('play', 'feature-graphic.png')
  await render(browser, featureGraphic(board), 'feature-graphic', { width: 1024, height: 500, scale: 1 }, feature)
  written.push(check(feature, { width: 1024, height: 500, alpha: false }))

  const icon = output('play', 'icon-512.png')
  await render(browser, playIcon(), 'play-icon', { width: 512, height: 512, scale: 1 }, icon)
  fs.writeFileSync(icon, addOpaqueAlpha(fs.readFileSync(icon)))
  written.push(check(icon, { width: 512, height: 512, alpha: true }))

  const og = output('social', 'og-1200x630.png')
  await render(browser, openGraph(board), 'og', { width: 1200, height: 630, scale: 1 }, og)
  written.push(check(og, { width: 1200, height: 630, alpha: false }))

  const squareFile = output('social', 'square-1080.png')
  await render(browser, square(fileUrl(rawFile('ios-iphone-6.9', 'plan'))), 'square', { width: 1080, height: 1080, scale: 1 }, squareFile)
  written.push(check(squareFile, { width: 1080, height: 1080, alpha: false }))

  sheet.push({
    title: 'Google Play and social',
    images: [feature, icon, og, squareFile].map((file) => ({ file: fileUrl(file), label: path.basename(file) })),
  })
  const sheetPage = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const sheetHtml = path.join(work, 'html', 'contact-sheet.html')
  fs.writeFileSync(sheetHtml, contactSheet(sheet))
  await sheetPage.goto(fileUrl(sheetHtml))
  await settle(sheetPage)
  await sheetPage.screenshot({ path: path.join(work, 'contact-sheet.png'), fullPage: true })
  await sheetPage.close()
  return written
}

const browser = await chromium.launch({ args: ['--force-color-profile=srgb', '--font-render-hinting=none'] })
try {
  if (!composeOnly) {
    console.log(`capturing ${baseURL} as ${email}`)
    const state = await signIn(browser)
    for (const device of devices) await captureDevice(browser, state, device)
    await capturePromo(browser, state)
  }
  console.log('compositing')
  for (const line of await compose(browser)) console.log(`  ${line}`)
  console.log(`contact sheet: ${path.join(work, 'contact-sheet.png')}`)
} finally {
  await browser.close()
}
