// HTML for every composited graphic. Playwright renders these pages at the exact store size, so captions, frames and
// promo layouts are CSS rather than hand edits.
import { ink, promo, type Device, type Scene } from './listing.ts'

const fontFile = (pkg: string, file: string) => new URL(`../../node_modules/@fontsource/${pkg}/files/${file}`, import.meta.url).href
const markUrl = new URL('../../public/favicon.svg', import.meta.url).href

const fonts = `
@font-face { font-family: Oswald; font-weight: 700; src: url(${fontFile('oswald', 'oswald-latin-700-normal.woff2')}); }
@font-face { font-family: Oswald; font-weight: 500; src: url(${fontFile('oswald', 'oswald-latin-500-normal.woff2')}); }
@font-face { font-family: 'IBM Plex Sans'; font-weight: 400; src: url(${fontFile('ibm-plex-sans', 'ibm-plex-sans-latin-400-normal.woff2')}); }
@font-face { font-family: 'IBM Plex Sans'; font-weight: 500; src: url(${fontFile('ibm-plex-sans', 'ibm-plex-sans-latin-500-normal.woff2')}); }
@font-face { font-family: 'IBM Plex Mono'; font-weight: 500; src: url(${fontFile('ibm-plex-mono', 'ibm-plex-mono-latin-500-normal.woff2')}); }
`

const base = (width: number, height: number) => `
${fonts}
* { box-sizing: border-box; margin: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; }
body {
  position: relative;
  background: ${ink.ground};
  color: ${ink.bone};
  font-family: 'IBM Plex Sans', system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
h1, .wordmark, .kicker { font-family: Oswald, system-ui, sans-serif; text-transform: uppercase; font-weight: 700; }
h1 { line-height: 0.98; letter-spacing: 0.005em; text-wrap: balance; }
p { color: ${ink.graphite}; line-height: 1.4; text-wrap: pretty; }
.kicker { display: flex; align-items: center; gap: 0.5em; font-weight: 500; letter-spacing: 0.04em; color: ${ink.bone}; }
.swatch { width: 0.72em; height: 0.72em; border-radius: 2px; background: var(--stage); }
.rail { position: absolute; left: 0; right: 0; top: 0; height: var(--rail, 6px); background: var(--stage); }
.screen {
  position: absolute;
  overflow: hidden;
  border: 1px solid ${ink.rule};
  border-radius: var(--radius);
  background: ${ink.deep};
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}
.screen img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top left; }
.wordmark { display: inline-flex; align-items: center; gap: 0.4em; letter-spacing: 0.02em; }
.wordmark img { width: 1.15em; height: 1.15em; }
`

const page = (width: number, height: number, css: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${base(width, height)}${css}</style></head><body>${body}</body></html>`

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function screenshotFrame(device: Device, scene: Scene, capture: string) {
  const { width, height } = device.canvas
  const { screen } = device
  const portrait = device.orientation === 'portrait'
  const phone = device.layout === 'phone'
  const size = portrait
    ? phone
      ? { kicker: 15, title: 40, body: 17 }
      : { kicker: 22, title: 72, body: 26 }
    : { kicker: 20, title: 58, body: 22 }
  const gap = phone ? 30 : 44
  // Portrait stacks the caption and the screen, so the screen starts just below however many lines the caption takes
  // (never above screen.top) and runs off the bottom edge. Landscape puts the caption in a column beside the screen.
  const layout = portrait
    ? `
body { display: flex; flex-direction: column; padding: ${phone ? 38 : 74}px ${width - screen.left - screen.width}px 0 ${screen.left}px; }
.caption { min-height: ${screen.top - (phone ? 38 : 74) - gap}px; margin-bottom: ${gap}px; }
.screen { position: relative; width: ${screen.width}px; flex: 1 0 0; margin-bottom: ${height - screen.top - screen.height}px; }`
    : `
.caption { position: absolute; left: 64px; width: ${screen.left - 64 - 56}px; top: ${screen.top + 56}px; }
.screen { left: ${screen.left}px; top: ${screen.top}px; width: ${screen.width}px; height: ${screen.height}px; }`
  const css = `
body { --stage: ${scene.colour}; --radius: ${phone ? 22 : 18}px; --rail: ${phone ? 6 : 8}px; }
.caption { display: flex; flex-direction: column; gap: ${portrait && phone ? 12 : 18}px; }
.kicker { font-size: ${size.kicker}px; }
h1 { font-size: ${size.title}px; }
p { font-size: ${size.body}px; max-width: 30ch; }
${layout}
`
  return page(
    width,
    height,
    css,
    `<div class="rail"></div>
<div class="caption">
  <div class="kicker"><span class="swatch"></span>${escape(scene.kicker)}</div>
  <h1>${escape(scene.title)}</h1>
  <p>${escape(scene.body)}</p>
</div>
<div class="screen"><img src="${capture}" alt=""></div>`,
  )
}

// A strip of the five stage colours in board order, the way the landing page's hero ticket shows them.
const stages = [ink.queue, ink.upNext, ink.printing, ink.finishing, ink.ready]
const stageStrip = (cell: number, gap: number) =>
  `<div class="stages" style="display:flex;gap:${gap}px">${stages.map((colour) => `<span style="width:${cell}px;height:${cell}px;border-radius:2px;background:${colour}"></span>`).join('')}</div>`

// Google Play's feature graphic: 1024 × 500, shown behind the listing header and in promotions.
export function featureGraphic(board: string) {
  const css = `
.copy { position: absolute; left: 56px; top: 0; bottom: 0; width: 420px; display: flex; flex-direction: column; justify-content: center; gap: 18px; }
.wordmark { font-size: 46px; }
h1 { font-size: 30px; font-weight: 500; color: ${ink.bone}; letter-spacing: 0.02em; }
p { font-size: 17px; max-width: 26em; }
.screen { --radius: 14px; left: 520px; top: 56px; width: 560px; height: 500px; border-radius: 14px 0 0 0; }
`
  return page(
    1024,
    500,
    css,
    `<div class="copy">
  <div class="wordmark"><img src="${markUrl}" alt="">STL Quest</div>
  <h1>${escape(promo.subtitle)}</h1>
  ${stageStrip(14, 6)}
  <p>${escape(promo.line)}</p>
</div>
<div class="screen"><img src="${board}" alt=""></div>`,
  )
}

// Open Graph card for links to the listing: 1200 × 630.
export function openGraph(board: string) {
  const css = `
.top { position: absolute; left: 64px; right: 64px; top: 52px; display: flex; align-items: center; justify-content: space-between; }
.wordmark { font-size: 40px; }
.tag { font-family: Oswald, system-ui, sans-serif; font-weight: 500; text-transform: uppercase; letter-spacing: 0.04em; font-size: 24px; color: ${ink.graphite}; }
h1 { position: absolute; left: 64px; right: 64px; top: 128px; font-size: 52px; }
.screen { --radius: 16px; left: 64px; right: 64px; top: 268px; height: 420px; width: auto; }
`
  return page(
    1200,
    630,
    css,
    `<div class="top">
  <div class="wordmark"><img src="${markUrl}" alt="">STL Quest</div>
  <div class="tag">${escape(promo.subtitle)}</div>
</div>
<h1>Take requests. Plan the queue. Track every copy.</h1>
<div class="screen"><img src="${board}" alt=""></div>`,
  )
}

// A square for social posts: 1080 × 1080.
export function square(phone: string) {
  const css = `
.copy { position: absolute; left: 72px; top: 0; bottom: 0; width: 470px; display: flex; flex-direction: column; justify-content: center; gap: 26px; }
.wordmark { font-size: 44px; }
h1 { font-size: 66px; }
p { font-size: 24px; }
.screen { --radius: 26px; left: 580px; top: 140px; width: 440px; height: 940px; }
`
  return page(
    1080,
    1080,
    css,
    `<div class="copy">
  <div class="wordmark"><img src="${markUrl}" alt="">STL Quest</div>
  <h1>Your print queue, in your pocket</h1>
  ${stageStrip(18, 8)}
  <p>${escape(promo.line)}</p>
</div>
<div class="screen"><img src="${phone}" alt=""></div>`,
  )
}

// Google Play's 512 × 512 icon, drawn from the 1024 App Store icon.
export function playIcon() {
  const icon = new URL('../assets/icon.png', import.meta.url).href
  return page(512, 512, 'img { display: block; width: 512px; height: 512px; }', `<img src="${icon}" alt="">`)
}

// A sheet of every output, for the pull request and for review.
export function contactSheet(groups: { title: string; images: { file: string; label: string }[] }[]) {
  const css = `
body { height: auto; padding: 40px; }
html, body { width: 1600px; height: auto; overflow: visible; }
h2 { font-family: Oswald, system-ui, sans-serif; text-transform: uppercase; font-size: 26px; margin: 28px 0 14px; }
.row { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
figure { display: flex; flex-direction: column; gap: 6px; }
figure img { height: 300px; border: 1px solid ${ink.rule}; }
figcaption { font-family: 'IBM Plex Mono', monospace; font-size: 13px; color: ${ink.graphite}; }
`
  const body = groups
    .map(
      (group) =>
        `<h2>${escape(group.title)}</h2><div class="row">${group.images
          .map((image) => `<figure><img src="${image.file}" alt=""><figcaption>${escape(image.label)}</figcaption></figure>`)
          .join('')}</div>`,
    )
    .join('')
  return page(1600, 0, css, body)
}
