import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import type { Consumable, FilamentConsumable } from './consumables'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, priceRequest, roundQuote } from './priceCalculator'
import { automaticPrintEstimate } from './printEstimates'
import {
  accentForeground,
  DEFAULT_REQUEST_FORM_SETTINGS,
  EMBED_HEIGHT_MESSAGE,
  embedOrigin,
  embedSnippet,
  scriptLiteral,
  REQUEST_FORM_LIMITS,
  quotePublicRequest,
  requestFormMaterials,
  requestFormPath,
  storedRequestFormSettings,
  confirmationPath,
  openRequestForm,
  publicRequestName,
  validCaptchaKey,
  validRequestFormSettings,
  type QuoteInput,
} from './requestForm'
import { PRICE_CALCULATOR_SETTING } from './priceCalculator'
import { REQUEST_FORM_SETTING } from './requestForm'

const rates = { ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'GBP' as const }
const pla: FilamentConsumable = {
  id: 'pla',
  kind: 'filament',
  name: 'PLA · Black',
  colour: { name: 'Black', hex: '#000000' },
  pricePerKg: 20,
}
const petg: FilamentConsumable = { id: 'petg', kind: 'filament', name: 'PETG', pricePerKg: 80 }
const consumables: Consumable[] = [
  pla,
  petg,
  { id: 'old', kind: 'filament', name: 'Old', pricePerKg: 1, archived: true },
  { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 120, densityGramsPerMl: 1.2 },
  { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 10 },
]
const workspace = { rates, consumables, equipment: [], form: DEFAULT_REQUEST_FORM_SETTINGS }
const cube: QuoteInput = {
  printType: 'filament',
  quantity: 1,
  geometry: { volumeMm3: 20 ** 3, surfaceAreaMm2: 6 * 20 ** 2, heightMm: 20 },
}

describe('public request form quote', () => {
  it('prices a copy as the request estimate prices an unassigned print in the default material', () => {
    const estimate = automaticPrintEstimate(
      { printType: 'filament', modelVolumeMm3: 8_000, modelSurfaceAreaMm2: 2_400, modelHeightMm: 20 },
      rates,
    )!
    const expected = roundQuote(priceRequest({ rates, consumables }, { ...estimate, printType: 'filament', quantity: 1 })!.result, 'GBP')

    expect(quotePublicRequest(workspace, cube)).toEqual({
      currency: 'GBP',
      perCopy: expected.suggestedPrice,
      total: expected.suggestedPrice,
      minimumApplied: false,
      source: 'geometry',
    })
  })

  it('prices a filament print from the slicer’s time and grams when the worker estimated it', () => {
    const sliced = { source: 'slicer' as const, minutes: 95, grams: 42 }
    const expected = roundQuote(
      priceRequest({ rates, consumables }, { material: 42, materialUnit: 'g', minutes: 95, printType: 'filament', quantity: 1 })!.result,
      'GBP',
    )

    expect(quotePublicRequest(workspace, { ...cube, slicer: sliced })).toEqual({
      currency: 'GBP',
      perCopy: expected.suggestedPrice,
      total: expected.suggestedPrice,
      minimumApplied: false,
      source: 'slicer',
    })
    expect(quotePublicRequest(workspace, { ...cube, slicer: sliced })!.perCopy).not.toBe(quotePublicRequest(workspace, cube)!.perCopy)
  })

  it('prices from geometry, saying the slicer estimate was unavailable, when the worker did not answer', () => {
    const geometry = quotePublicRequest(workspace, cube)!
    expect(quotePublicRequest(workspace, { ...cube, slicer: { source: 'unavailable' } })).toEqual({
      ...geometry,
      source: 'slicer_unavailable',
    })
  })

  it('never prices a resin print from a slicer estimate', () => {
    const resin = { ...cube, printType: 'resin' as const }
    expect(quotePublicRequest(workspace, { ...resin, slicer: { source: 'slicer', minutes: 95, grams: 42 } })).toEqual(
      quotePublicRequest(workspace, resin),
    )
  })

  it('prices the material the requester chose', () => {
    const cheap = quotePublicRequest(workspace, cube)!
    const dear = quotePublicRequest(workspace, { ...cube, materialId: 'petg' })!

    expect(dear.perCopy).toBeGreaterThan(cheap.perCopy)
  })

  it('falls back to the default material for one the workspace archived or never offered', () => {
    const offered = quotePublicRequest(workspace, cube)
    expect(quotePublicRequest(workspace, { ...cube, materialId: 'old' })).toEqual(offered)
    expect(quotePublicRequest(workspace, { ...cube, materialId: 'grey' })).toEqual(offered)
  })

  it('multiplies the copy price by the quantity for the total', () => {
    const one = quotePublicRequest(workspace, cube)!
    const three = quotePublicRequest(workspace, { ...cube, quantity: 3 })!

    expect(three.perCopy).toBe(one.perCopy)
    expect(three.total).toBeCloseTo(one.perCopy * 3, 10)
  })

  it('rounds each copy up to the workspace step', () => {
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, priceRoundingStep: 5 } }, { ...cube, quantity: 2 })!

    expect(quote.perCopy).toBe(5)
    expect(quote.total).toBe(10)
  })

  it('keeps a price already on the step', () => {
    const exact = quotePublicRequest(workspace, cube)!.perCopy
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, priceRoundingStep: exact } }, cube)!

    expect(quote.perCopy).toBe(exact)
  })

  it('raises a small order to the minimum order price', () => {
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, minimumOrderPrice: 25 } }, cube)!

    expect(quote.total).toBe(25)
    expect(quote.minimumApplied).toBe(true)
  })

  it('leaves an order above the minimum alone', () => {
    const quote = quotePublicRequest({ ...workspace, form: { ...workspace.form, minimumOrderPrice: 0.01 } }, { ...cube, quantity: 50 })!

    expect(quote.minimumApplied).toBe(false)
    expect(quote.total).toBeCloseTo(quote.perCopy * 50, 10)
  })

  it('prices nothing for a model with no volume', () => {
    expect(quotePublicRequest(workspace, { ...cube, geometry: { volumeMm3: 0 } })).toBeUndefined()
  })

  it('prices resin by height as well as volume', () => {
    const short = quotePublicRequest(workspace, { ...cube, printType: 'resin', geometry: { volumeMm3: 8_000, heightMm: 10 } })!
    const tall = quotePublicRequest(workspace, { ...cube, printType: 'resin', geometry: { volumeMm3: 8_000, heightMm: 100 } })!

    expect(tall.perCopy).toBeGreaterThan(short.perCopy)
  })
})

describe('public request form materials', () => {
  it('offers active materials of the print types the workspace prints, with no prices', () => {
    expect(requestFormMaterials(consumables, ['filament'])).toEqual([
      { id: 'pla', printType: 'filament', name: 'PLA · Black', colourHex: '#000000' },
      { id: 'petg', printType: 'filament', name: 'PETG' },
    ])
  })
})

describe('public request form settings', () => {
  it('starts closed and without prices', () => {
    expect(storedRequestFormSettings(undefined)).toEqual({ ...DEFAULT_REQUEST_FORM_SETTINGS, enabled: false, showPrices: false })
  })

  it('keeps what the workspace stored', () => {
    expect(storedRequestFormSettings({ enabled: true, minimumOrderPrice: 10 })).toMatchObject({ enabled: true, minimumOrderPrice: 10 })
  })

  it('links the form under the workspace slug', () => {
    expect(requestFormPath('print-club')).toBe('/r/print-club')
  })
})

describe('public request form settings limits', () => {
  it('accepts the defaults and amounts within their limits', () => {
    expect(validRequestFormSettings(DEFAULT_REQUEST_FORM_SETTINGS)).toBe(true)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, minimumOrderPrice: 15, priceRoundingStep: 0.5 })).toBe(true)
  })

  it('refuses a daily limit below one, above its maximum, or not whole', () => {
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, dailySubmissionLimit: 1 })).toBe(true)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, dailySubmissionLimit: 0 })).toBe(false)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, dailySubmissionLimit: 1_001 })).toBe(false)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, dailySubmissionLimit: 2.5 })).toBe(false)
  })

  it('refuses negative amounts and a note past its length', () => {
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, minimumOrderPrice: -1 })).toBe(false)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, priceRoundingStep: Number.NaN })).toBe(false)
    expect(validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, priceNote: 'x'.repeat(201) })).toBe(false)
  })
})

describe('sites that may frame the form', () => {
  it('reduces what an operator typed to the origin a browser frames from', () => {
    expect(
      ['https://shop.example/pages/order?x=1', 'shop.example', ' HTTP://Shop.Example:8080/ ', 'https://shop.example:443'].map(embedOrigin),
    ).toEqual(['https://shop.example', 'https://shop.example', 'http://shop.example:8080', 'https://shop.example'])
  })

  it('refuses what no browser frames from', () => {
    expect(
      [
        '',
        '   ',
        'javascript:alert(1)',
        'data:text/html,hi',
        'ftp://shop.example',
        'https://user:pw@shop.example',
        '/pages/order',
        `https://${'a'.repeat(200)}.example`,
      ].map(embedOrigin),
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
  })

  it('refuses a host the framing policy would read as a wildcard, a separator, or a source it cannot parse', () => {
    expect(
      ['*', '*.com', 'https://*.shop.example', 'shop.example;sandbox', 'shop.example,club.example', "shop.example'", '[::1]:8080'].map(
        embedOrigin,
      ),
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined])
    expect(['https://xn--bcher-kva.example', 'Bücher.example', 'http://192.168.1.20:8080'].map(embedOrigin)).toEqual([
      'https://xn--bcher-kva.example',
      'https://xn--bcher-kva.example',
      'http://192.168.1.20:8080',
    ])
  })

  it('stores only distinct origins, as the framing policy names them, up to the limit', () => {
    const valid = (embedOrigins: string[]) => validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, embedOrigins })
    const many = Array.from({ length: REQUEST_FORM_LIMITS.embedOrigins + 1 }, (_, index) => `https://shop${index}.example`)

    expect([
      valid(['https://shop.example', 'http://localhost:8080']),
      valid(['https://shop.example/']),
      valid(['shop.example']),
      valid(["https://shop.example 'unsafe-inline'"]),
      valid(['https://shop.example', 'https://shop.example']),
      valid(many.slice(1)),
      valid(many),
    ]).toEqual([true, false, false, false, false, true, false])
  })
})

describe('form accent colour', () => {
  it('stores a six-digit colour or none', () => {
    const valid = (accentColor: string) => validRequestFormSettings({ ...DEFAULT_REQUEST_FORM_SETTINGS, accentColor })
    expect(['', '#1F5FD1', '#abcdef', 'red', '#abc', '#12345g', 'url(x)'].map(valid)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ])
  })

  it('puts near-black text on a light accent and white on a dark one', () => {
    expect(['#ffd400', '#ffffff', '#5cc27f', '#1f5fd1', '#cf3119', '#000000'].map(accentForeground)).toEqual([
      '#17181a',
      '#17181a',
      '#17181a',
      '#ffffff',
      '#ffffff',
      '#ffffff',
    ])
  })
})

describe('embed snippet', () => {
  const snippet = embedSnippet('https://print.example/r/acme', 'Request a print from "Acme" & <Co>')

  it('frames the form in embed mode, titled for screen readers', () => {
    expect(snippet).toContain(
      '<iframe src="https://print.example/r/acme?embed=1" title="Request a print from &quot;Acme&quot; &amp; &lt;Co>"',
    )
  })

  it('writes values into its script so none can end the script element', () => {
    const hostile = '</script><script>alert(1)</script>\u2028'
    const literal = scriptLiteral(hostile)

    expect(literal).not.toMatch(/[<>/\u2028\u2029]/)
    expect(runInNewContext(literal)).toBe(hostile)
    // The whole snippet holds exactly one script element, whatever the case of its tags.
    const lower = snippet.toLowerCase()
    expect([lower.split('<script').length, lower.split('</script').length]).toEqual([2, 2])
  })

  it("sizes only the frame that posted, and only from the form's origin", () => {
    const form = {}
    const other = {}
    const frames = [
      { contentWindow: form, style: { height: '640px' } },
      { contentWindow: other, style: { height: '200px' } },
    ]
    // The snippet's script, run on a host page that holds the form's frame and one other.
    let listener: (event: { origin: string; source: unknown; data: unknown }) => void = () => {}
    const script = snippet.slice(snippet.indexOf('<script>') + '<script>'.length, snippet.lastIndexOf('</script>'))
    runInNewContext(script, {
      addEventListener: (_type: string, handler: typeof listener) => (listener = handler),
      document: { querySelectorAll: () => frames },
    })
    const post = (origin: string, source: unknown, data: unknown) => listener({ origin, source, data })

    post('https://evil.example', form, { type: EMBED_HEIGHT_MESSAGE, height: 900 })
    post('https://print.example', form, { type: 'other', height: 900 })
    post('https://print.example', form, null)
    expect(frames.map((frame) => frame.style.height)).toEqual(['640px', '200px'])

    post('https://print.example', form, { type: EMBED_HEIGHT_MESSAGE, height: 812.2 })
    expect(frames.map((frame) => frame.style.height)).toEqual(['813px', '200px'])
  })
})

describe('an open public request form', () => {
  const settings = (values: Record<string, unknown>) => ({ getSetting: async <T>(key: string) => values[key] as T | undefined })

  it('is closed until the workspace turns it on', async () => {
    expect(await openRequestForm(settings({}))).toBeUndefined()
    expect(await openRequestForm(settings({ [REQUEST_FORM_SETTING]: { enabled: false, showPrices: true } }))).toBeUndefined()
  })

  it('takes requests with or without prices, and quotes only once the workspace saved its pricing', async () => {
    const on = { enabled: true, showPrices: true }
    expect(await openRequestForm(settings({ [REQUEST_FORM_SETTING]: { enabled: true } }))).toMatchObject({ quotes: false })
    expect(await openRequestForm(settings({ [REQUEST_FORM_SETTING]: on }))).toMatchObject({ quotes: false })
    expect(await openRequestForm(settings({ [REQUEST_FORM_SETTING]: on, [PRICE_CALCULATOR_SETTING]: rates }))).toMatchObject({
      quotes: true,
    })
  })
})

describe('a public request', () => {
  it('is named after its file, or the last part of its link, or the link’s host', () => {
    expect(publicRequestName({ fileName: 'Wall hook v2.stl' })).toBe('Wall hook v2')
    expect(publicRequestName({ fileName: '.stl' })).toBe('.stl')
    expect(publicRequestName({ sourceUrl: 'https://models.example/things/wall%20hook/' })).toBe('wall hook')
    expect(publicRequestName({ sourceUrl: 'https://models.example/%E0%A4%A' })).toBe('%E0%A4%A')
    expect(publicRequestName({ sourceUrl: 'https://models.example' })).toBe('models.example')
    expect(publicRequestName({ fileName: `${'x'.repeat(500)}.stl` }).length).toBeLessThan(500)
  })

  it('is confirmed on a page under its token', () => {
    expect(confirmationPath('abc_DEF-123')).toBe('/confirm/abc_DEF-123')
  })
})

describe('captcha keys', () => {
  it('takes keys as Turnstile issues them and nothing that could break out of a header or a page', () => {
    expect(validCaptchaKey('0x4AAAAAAABkMYinukE8nzY')).toBe(true)
    expect(validCaptchaKey('1x0000000000000000000000000000000AA')).toBe(true)
    expect(validCaptchaKey('')).toBe(false)
    expect(validCaptchaKey('key with spaces')).toBe(false)
    expect(validCaptchaKey('key"><script>')).toBe(false)
    expect(validCaptchaKey('x'.repeat(201))).toBe(false)
  })
})
