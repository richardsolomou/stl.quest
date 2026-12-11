import { describe, expect, it } from 'vitest'
import type { Consumable, FilamentConsumable, ResinConsumable } from '../consumables'
import type { FilamentPreset } from '../filamentPresets'
import type { ResinPreset } from '../resinPresets'
import type { Store } from '../stores'
import generated from '../../../catalogs/filaments/catalog.generated.json'
import generatedResins from '../../../catalogs/resins/catalog.generated.json'
import {
  BAMBU_LAB_EU_FRENCH_TEXT,
  BAMBU_LAB_EU_GERMAN_TEXT,
  BAMBU_LAB_EU_HTML,
  BAMBU_LAB_EU_TEXT,
  ELEGOO_DE_TEXT,
  ELEGOO_EU_TEXT,
  FORMLABS_EU_TEXT,
} from './fixtures'
import { parseOrderEmail, type OrderLine } from './orderEmail'
import { matchOrderLine, orderLineAmount, orderLinePrice, orderRestock, type OrderRestockChoice } from './orderRestock'

const preset = (id: string, name: string, colours: [string, string, string?][], brand = 'Bambu Lab'): FilamentPreset => ({
  id,
  brand,
  name,
  colors: colours.map(([en, hex, code]) => ({ hex, names: { en }, ...(code && { code }) })),
  source: { id: 'spoolmandb', url: 'https://example.com' },
})

const catalogue = [
  preset('filament-bambu-lab-pla', 'PLA Basic', [
    ['Gray', '#8E9089', '10103'],
    ['Jade White', '#FFFFFF', '10100'],
  ]),
  preset('filament-bambu-lab-matte-pla', 'Matte PLA', [['Charcoal', '#000000']]),
  preset('filament-bambu-lab-hf-petg', 'HF PETG', [['Black', '#000000']]),
  preset('filament-other-pla', 'PLA Basic', [['Gray', '#808080']], 'Other Brand'),
]

const filament = (overrides: Partial<FilamentConsumable> = {}): FilamentConsumable => ({
  id: 'basic-gray',
  kind: 'filament',
  name: 'Bambu Lab PLA Basic · Gray',
  filamentPresetId: 'filament-bambu-lab-pla',
  colour: { name: 'Gray', hex: '#8E9089' },
  pricePerKg: 20,
  ...overrides,
})

const line = (overrides: Partial<OrderLine> = {}): OrderLine => ({
  product: 'PLA Basic',
  colour: { name: 'Gray', code: '10103' },
  form: 'refill',
  grams: 1_000,
  quantity: 2,
  linePrice: 33.98,
  ...overrides,
})

const none = new Set<string>()

describe('matchOrderLine', () => {
  it('matches the library filament of the catalogue product and colour', () => {
    expect(matchOrderLine('bambu-lab', line(), [filament()], catalogue, none)).toEqual({ kind: 'library', consumableId: 'basic-gray' })
  })

  it('matches a product whose words come in another order', () => {
    const matte = filament({ id: 'matte', filamentPresetId: 'filament-bambu-lab-matte-pla', colour: { name: 'Charcoal', hex: '#000000' } })
    expect(matchOrderLine('bambu-lab', line({ product: 'PLA Matte', colour: { name: 'Charcoal' } }), [matte], catalogue, none)).toEqual({
      kind: 'library',
      consumableId: 'matte',
    })
  })

  it('matches grey and gray alike', () => {
    expect(matchOrderLine('bambu-lab', line({ colour: { name: 'Grey' } }), [filament()], catalogue, none).kind).toBe('library')
  })

  it('says Spoolman manages a matched filament it is linked to', () => {
    expect(matchOrderLine('bambu-lab', line(), [filament()], catalogue, new Set(['basic-gray']))).toEqual({
      kind: 'spoolman',
      consumableId: 'basic-gray',
    })
  })

  it('offers the catalogue colour when the library lacks it', () => {
    expect(matchOrderLine('bambu-lab', line({ colour: { name: 'Jade White' } }), [filament()], catalogue, none)).toEqual({
      kind: 'catalogue',
      presetId: 'filament-bambu-lab-pla',
      colour: { name: 'Jade White', hex: '#FFFFFF' },
    })
  })

  it('matches only the shop’s own brand in the catalogue', () => {
    const other = filament({ id: 'other', filamentPresetId: 'filament-other-pla', colour: { name: 'Gray', hex: '#808080' } })
    expect(matchOrderLine('bambu-lab', line(), [other], catalogue, none)).toEqual({
      kind: 'catalogue',
      presetId: 'filament-bambu-lab-pla',
      colour: { name: 'Gray', hex: '#8E9089' },
    })
  })

  it('matches a filament of the user’s own by every word of its title and colour', () => {
    const own = filament({ id: 'own', name: 'Bambu PLA Basic Gray', filamentPresetId: undefined, colour: undefined })
    expect(matchOrderLine('bambu-lab', line(), [own], [], none)).toEqual({ kind: 'library', consumableId: 'own' })
  })

  it('leaves a line that fits several of the user’s own filaments unmatched', () => {
    const own = (id: string) => filament({ id, name: `PLA Basic Gray ${id}`, filamentPresetId: undefined, colour: undefined })
    expect(matchOrderLine('bambu-lab', line(), [own('a'), own('b')], [], none)).toEqual({ kind: 'unmatched' })
  })

  it('skips archived filaments', () => {
    expect(matchOrderLine('bambu-lab', line(), [filament({ archived: true })], catalogue, none).kind).toBe('catalogue')
  })

  it('matches a colour by its code whatever name the email gives it', () => {
    expect(matchOrderLine('bambu-lab', line({ colour: { name: 'Grau', code: '10103' } }), [filament()], catalogue, none)).toEqual({
      kind: 'library',
      consumableId: 'basic-gray',
    })
  })

  it('offers the catalogue colour a code names in another language', () => {
    expect(matchOrderLine('bambu-lab', line({ colour: { name: 'Jade-Weiß', code: '10100' } }), [], catalogue, none)).toEqual({
      kind: 'catalogue',
      presetId: 'filament-bambu-lab-pla',
      colour: { name: 'Jade White', hex: '#FFFFFF' },
    })
  })

  it('matches by colour name when the catalogue lacks the code', () => {
    expect(matchOrderLine('bambu-lab', line({ colour: { name: 'Gray', code: '99999' } }), [filament()], catalogue, none).kind).toBe(
      'library',
    )
  })

  it('matches a code only among the shop’s own brand', () => {
    const other = [preset('filament-other-pla', 'PLA Basic', [['Grau', '#808080', '10103']], 'Other Brand')]
    expect(matchOrderLine('bambu-lab', line({ colour: { name: 'Grau', code: '10103' } }), [], other, none)).toEqual({ kind: 'unmatched' })
  })

  it('leaves an unknown product unmatched', () => {
    expect(matchOrderLine('bambu-lab', line({ product: 'PLA Mystery', colour: { name: 'Gray' } }), [filament()], catalogue, none)).toEqual({
      kind: 'unmatched',
    })
  })
})

describe('orderLineAmount', () => {
  it('multiplies the stated weight by the quantity', () => {
    expect(orderLineAmount(line(), filament())).toBe(2_000)
  })

  it('falls back to the pack size', () => {
    expect(orderLineAmount(line({ grams: undefined }), filament({ packSize: 500 }))).toBe(1_000)
  })
})

describe('orderLinePrice', () => {
  it('is the price per kilogram of filament', () => {
    expect(orderLinePrice(line(), filament())).toBe(16.99)
  })

  it('is unknown without a line price', () => {
    expect(orderLinePrice(line({ linePrice: undefined }), filament())).toBeUndefined()
  })
})

describe('orderRestock', () => {
  const consumables: Consumable[] = [filament()]
  const context = { consumables, stores: [], catalogue, currency: 'EUR' as const, updatePrices: false, newId: () => 'new-id' }
  const order = { vendor: 'bambu-lab' as const, currency: 'EUR' as const }

  it('restocks a library filament by what the line holds', () => {
    expect(orderRestock(order, [{ line: line(), consumableId: 'basic-gray' }], context).restocks).toEqual([
      { consumableId: 'basic-gray', amount: 2_000 },
    ])
  })

  it('adds lines for the same filament together', () => {
    const choices: OrderRestockChoice[] = [
      { line: line(), consumableId: 'basic-gray' },
      { line: line({ quantity: 1, linePrice: 19.99 }), consumableId: 'basic-gray' },
    ]
    expect(orderRestock(order, choices, context).restocks).toEqual([{ consumableId: 'basic-gray', amount: 3_000 }])
  })

  it('queues a spool in Spoolman for each spool a line of a filament Spoolman manages holds', () => {
    expect(orderRestock(order, [{ line: line(), spoolman: 'basic-gray' }], context).spoolman).toEqual([
      { consumableId: 'basic-gray', spools: 2, grams: 1_000 },
    ])
  })

  it('leaves the stock of a filament Spoolman manages alone', () => {
    expect(orderRestock(order, [{ line: line(), spoolman: 'basic-gray' }], context).restocks).toEqual([])
  })

  it('changes no price unless asked', () => {
    expect(orderRestock(order, [{ line: line(), consumableId: 'basic-gray' }], context).prices).toEqual([])
  })

  it('prices a filament from what its lines cost together when asked', () => {
    const choices: OrderRestockChoice[] = [
      { line: line(), consumableId: 'basic-gray' },
      { line: line({ quantity: 1, linePrice: 19.99 }), consumableId: 'basic-gray' },
    ]
    expect(orderRestock(order, choices, { ...context, updatePrices: true }).prices).toEqual([{ consumableId: 'basic-gray', price: 17.99 }])
  })

  it('takes no price from an order in another currency', () => {
    expect(
      orderRestock({ ...order, currency: 'GBP' }, [{ line: line(), consumableId: 'basic-gray' }], { ...context, updatePrices: true })
        .prices,
    ).toEqual([])
  })

  it('takes a price from an order in the currency of the filament’s store', () => {
    const stores: Store[] = [{ id: 'bambu-uk', name: 'Bambu Lab UK', currency: 'GBP', exchangeRate: 1.15 }]
    expect(
      orderRestock({ ...order, currency: 'GBP' }, [{ line: line(), consumableId: 'basic-gray' }], {
        ...context,
        consumables: [{ ...filament(), storeId: 'bambu-uk' }],
        stores,
        updatePrices: true,
      }).prices,
    ).toEqual([{ consumableId: 'basic-gray', price: 16.99 }])
  })

  it('takes no workspace-currency price for a filament whose store has its own', () => {
    const stores: Store[] = [{ id: 'bambu-uk', name: 'Bambu Lab UK', currency: 'GBP', exchangeRate: 1.15 }]
    expect(
      orderRestock(order, [{ line: line(), consumableId: 'basic-gray' }], {
        ...context,
        consumables: [{ ...filament(), storeId: 'bambu-uk' }],
        stores,
        updatePrices: true,
      }).prices,
    ).toEqual([])
  })

  it('adds a catalogue colour priced from the order', () => {
    const choice: OrderRestockChoice = {
      line: line(),
      add: { presetId: 'filament-bambu-lab-pla', colour: { name: 'Jade White', hex: '#FFFFFF' } },
    }
    expect(orderRestock(order, [choice], context).added).toEqual([
      {
        id: 'new-id',
        kind: 'filament',
        name: 'Bambu Lab PLA Basic · Jade White',
        filamentPresetId: 'filament-bambu-lab-pla',
        colour: { name: 'Jade White', hex: '#FFFFFF' },
        pricePerKg: 16.99,
      },
    ])
  })

  it('adds one filament for two lines of the same catalogue colour', () => {
    const add = { presetId: 'filament-bambu-lab-pla', colour: { name: 'Jade White', hex: '#FFFFFF' } }
    let next = 0
    const result = orderRestock(
      order,
      [
        { line: line(), add },
        { line: line({ form: 'spool' }), add },
      ],
      {
        ...context,
        newId: () => `new-${(next += 1)}`,
      },
    )
    expect(result.restocks).toEqual([{ consumableId: 'new-1', amount: 4_000 }])
  })

  it('leaves out a catalogue colour it cannot price', () => {
    const choice: OrderRestockChoice = {
      line: line(),
      add: { presetId: 'filament-bambu-lab-pla', colour: { name: 'Jade White', hex: '#FFFFFF' } },
    }
    expect(orderRestock({ ...order, currency: 'GBP' }, [choice], context)).toEqual({
      vendor: 'bambu-lab',
      added: [],
      prices: [],
      restocks: [],
    })
  })
})

describe('the filament catalogue', () => {
  it('names every Bambu Lab filament of the sample orders', () => {
    const presets = generated.presets as FilamentPreset[]
    const lines = [BAMBU_LAB_EU_TEXT, BAMBU_LAB_EU_HTML].flatMap((email) => parseOrderEmail(email)?.lines ?? [])
    expect(lines.map((orderLine) => matchOrderLine('bambu-lab', orderLine, [], presets, none))).toEqual([
      { kind: 'catalogue', presetId: 'filament-bambu-lab-pla', colour: { name: 'Gray', hex: '#8E9089' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-matte-pla', colour: { name: 'Charcoal', hex: '#000000' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-hf-petg', colour: { name: 'Black', hex: '#000000' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-pla', colour: { name: 'Bambu Green', hex: '#00AE42' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-silk-pla', colour: { name: 'Gold', hex: '#E5B03D' } },
    ])
  })

  it('names every Bambu Lab filament of the German and French sample orders by its code', () => {
    const presets = generated.presets as FilamentPreset[]
    const lines = [BAMBU_LAB_EU_GERMAN_TEXT, BAMBU_LAB_EU_FRENCH_TEXT].flatMap((email) => parseOrderEmail(email)?.lines ?? [])
    expect(lines.map((orderLine) => matchOrderLine('bambu-lab', orderLine, [], presets, none))).toEqual([
      { kind: 'catalogue', presetId: 'filament-bambu-lab-pla', colour: { name: 'Jade White', hex: '#FFFFFF' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-pla', colour: { name: 'Gray', hex: '#8E9089' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-pla', colour: { name: 'Jade White', hex: '#FFFFFF' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-matte-pla', colour: { name: 'Charcoal', hex: '#000000' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-hf-petg', colour: { name: 'Black', hex: '#000000' } },
    ])
  })

  it('names a translated colour that the shop and the catalogue call differently by its code', () => {
    const presets = generated.presets as FilamentPreset[]
    const lines = [
      line({ product: 'PLA Glow', colour: { name: 'Leuchtendes Orange', code: '15300' } }),
      line({ product: 'PLA Sparkle', colour: { name: 'Or classique pailleté', code: '13402' } }),
    ]
    expect(lines.map((orderLine) => matchOrderLine('bambu-lab', orderLine, [], presets, none))).toEqual([
      { kind: 'catalogue', presetId: 'filament-bambu-lab-glow-pla', colour: { name: 'Orange', hex: '#FF9D5B' } },
      { kind: 'catalogue', presetId: 'filament-bambu-lab-sparkle-pla', colour: { name: 'Classic Gold', hex: '#CEA629' } },
    ])
  })
})

describe('resin and Elegoo orders', () => {
  const presets = generated.presets as FilamentPreset[]
  const resins = generatedResins.presets as ResinPreset[]
  const resin = (overrides: Partial<ResinConsumable> = {}): ResinConsumable => ({
    id: 'grey-v5',
    kind: 'resin',
    name: 'Formlabs Grey V5',
    resinPresetId: 'resin-formlabs-grey-v5',
    pricePerLitre: 110,
    densityGramsPerMl: 1.11,
    ...overrides,
  })
  const resinLine = (overrides: Partial<OrderLine> = {}): OrderLine => ({
    product: 'Grey Resin V5',
    kind: 'resin',
    millilitres: 1_000,
    quantity: 2,
    linePrice: 239.58,
    ...overrides,
  })
  const lines = (email: string) => parseOrderEmail(email)?.lines ?? []

  it('names each Formlabs resin of the sample order by its exact revision', () => {
    expect(lines(FORMLABS_EU_TEXT).map((orderLine) => matchOrderLine('formlabs', orderLine, [], presets, none, resins))).toEqual([
      { kind: 'catalogue', presetId: 'resin-formlabs-grey-v5' },
      { kind: 'catalogue', presetId: 'resin-formlabs-clear-v4-1' },
    ])
  })

  it('tells resins apart by the numbers in their names', () => {
    expect(matchOrderLine('formlabs', resinLine({ product: 'Tough 1500 Resin V2' }), [], presets, none, resins)).toEqual({
      kind: 'catalogue',
      presetId: 'resin-formlabs-tough-1500-v2',
    })
  })

  it('matches the library resin of the catalogue revision', () => {
    const older = resin({ id: 'grey-v4', resinPresetId: 'resin-formlabs-grey-v4-1' })
    expect(matchOrderLine('formlabs', resinLine(), [older, resin()], presets, none, resins)).toEqual({
      kind: 'library',
      consumableId: 'grey-v5',
    })
  })

  it('offers the catalogue revision when the library holds only another', () => {
    const older = resin({ id: 'grey-v4', resinPresetId: 'resin-formlabs-grey-v4-1' })
    expect(matchOrderLine('formlabs', resinLine(), [older], presets, none, resins)).toEqual({
      kind: 'catalogue',
      presetId: 'resin-formlabs-grey-v5',
    })
  })

  it('matches Elegoo filament by colour name, and resin the catalogue lacks by the library’s name for it', () => {
    const own = resin({ id: 'abs-like', name: 'Elegoo ABS-Like Resin V3.0 Grey', resinPresetId: undefined })
    expect(lines(ELEGOO_EU_TEXT).map((orderLine) => matchOrderLine('elegoo', orderLine, [own], presets, none, resins))).toEqual([
      { kind: 'unmatched' },
      { kind: 'catalogue', presetId: 'filament-elegoo-pla', colour: { name: 'Grey', hex: '#8F949B' } },
      { kind: 'library', consumableId: 'abs-like' },
    ])
  })

  it('never matches a resin line to a filament', () => {
    const own = filament({ id: 'abs-like', name: 'ABS-Like Resin V3.0 Grey', filamentPresetId: undefined, colour: undefined })
    expect(matchOrderLine('elegoo', lines(ELEGOO_EU_TEXT)[2], [own], presets, none, resins)).toEqual({ kind: 'unmatched' })
  })

  it('reads the German Elegoo product names', () => {
    const own = filament({ id: 'grau', name: 'Elegoo PLA Grau', filamentPresetId: undefined, colour: undefined })
    expect(matchOrderLine('elegoo', lines(ELEGOO_DE_TEXT)[0], [own], presets, none, resins)).toEqual({
      kind: 'library',
      consumableId: 'grau',
    })
  })

  it('never matches a library resin of another revision by its name', () => {
    const match = (product: string, name: string) =>
      matchOrderLine('formlabs', resinLine({ product }), [resin({ id: 'clear', name, resinPresetId: undefined })], presets, none, [])
    expect(match('Clear Resin V4', 'Formlabs Clear V4.1')).toEqual({ kind: 'unmatched' })
    expect(match('Clear Resin V5', 'Formlabs Clear V4.1')).toEqual({ kind: 'unmatched' })
    expect(match('Clear Resin V4.1', 'Formlabs Clear V4')).toEqual({ kind: 'unmatched' })
    expect(match('Clear Resin V4.1 (Form 3)', 'Formlabs Clear V4.1')).toEqual({ kind: 'library', consumableId: 'clear' })
    expect(match('Clear Resin (V4)', 'Formlabs Clear V4.1')).toEqual({ kind: 'unmatched' })
    expect(match('Clear Resin (V4.1)', 'Formlabs Clear V4.1')).toEqual({ kind: 'library', consumableId: 'clear' })
  })

  it('matches a library name that holds the colour in brackets', () => {
    const own = filament({ id: 'grau', name: 'Elegoo PLA (Grau)', filamentPresetId: undefined, colour: undefined })
    expect(matchOrderLine('elegoo', lines(ELEGOO_DE_TEXT)[0], [own], presets, none, resins)).toEqual({
      kind: 'library',
      consumableId: 'grau',
    })
  })

  it('restocks the weight an Elegoo title states, at its price per kilogram', () => {
    const [orderLine] = lines('ELEGOO EU\nPLA Basic 2KG × 1\nGrey\n€24,00\nTotal\n€24,00 EUR')
    const grey = { name: 'Grey', hex: '#8F949B' }
    expect(matchOrderLine('elegoo', orderLine, [], presets, none, resins)).toEqual({
      kind: 'catalogue',
      presetId: 'filament-elegoo-pla',
      colour: grey,
    })
    const result = orderRestock(
      { vendor: 'elegoo', currency: 'EUR' },
      [{ line: orderLine, add: { presetId: 'filament-elegoo-pla', colour: grey } }],
      { consumables: [], stores: [], catalogue: presets, resins, currency: 'EUR', updatePrices: false, newId: () => 'new-id' },
    )
    expect(result.added).toMatchObject([{ id: 'new-id', pricePerKg: 12 }])
    expect(result.restocks).toEqual([{ consumableId: 'new-id', amount: 2_000 }])
  })

  it('restocks a resin by the litres a line holds and prices it per litre', () => {
    const context = {
      consumables: [resin()],
      stores: [],
      catalogue: presets,
      resins,
      currency: 'EUR' as const,
      updatePrices: true,
      newId: () => 'new-id',
    }
    expect(orderRestock({ vendor: 'formlabs', currency: 'EUR' }, [{ line: resinLine(), consumableId: 'grey-v5' }], context)).toEqual({
      vendor: 'formlabs',
      added: [],
      prices: [{ consumableId: 'grey-v5', price: 119.79 }],
      restocks: [{ consumableId: 'grey-v5', amount: 2_000 }],
    })
  })

  it('restocks a resin sold by mass by the volume its density gives', () => {
    const abs = resin({ id: 'abs', densityGramsPerMl: 1.1 })
    const byMass = resinLine({ millilitres: undefined, grams: 1_000, quantity: 1, linePrice: 18.99 })
    expect(orderLineAmount(byMass, abs)).toBe(909)
    expect(orderLinePrice(byMass, abs)).toBe(20.89)
  })

  it('adds a catalogue resin priced per litre', () => {
    const context = {
      consumables: [],
      stores: [],
      catalogue: presets,
      resins,
      currency: 'EUR' as const,
      updatePrices: false,
      newId: () => 'new-id',
    }
    const result = orderRestock(
      { vendor: 'formlabs', currency: 'EUR' },
      [{ line: resinLine(), add: { presetId: 'resin-formlabs-grey-v5' } }],
      context,
    )
    expect(result.added).toEqual([
      {
        id: 'new-id',
        kind: 'resin',
        name: 'Formlabs Grey V5',
        resinPresetId: 'resin-formlabs-grey-v5',
        pricePerLitre: 119.79,
        densityGramsPerMl: 1.11,
      },
    ])
    expect(result.restocks).toEqual([{ consumableId: 'new-id', amount: 2_000 }])
  })
})
