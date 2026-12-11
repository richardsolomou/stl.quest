import { describe, expect, it } from 'vitest'
import {
  BAMBU_LAB_EU_FRENCH_TEXT,
  BAMBU_LAB_EU_GERMAN_TEXT,
  BAMBU_LAB_EU_HTML,
  BAMBU_LAB_EU_QUOTED_PRINTABLE,
  BAMBU_LAB_EU_TEXT,
  ELEGOO_DE_TEXT,
  ELEGOO_EU_TEXT,
  FORMLABS_EU_TEXT,
  FORMLABS_UK_TEXT,
} from './fixtures'
import { parseOrderEmail, type OrderParser } from './orderEmail'
import { moneyIn, orderEmailLines } from './orderText'

describe('parseOrderEmail', () => {
  it('reads each filament line of a Bambu Lab order copied as text', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_TEXT)?.lines).toEqual([
      { product: 'PLA Basic', colour: { name: 'Gray', code: '10103' }, form: 'refill', grams: 1_000, quantity: 2, linePrice: 33.98 },
      { product: 'PLA Matte', colour: { name: 'Charcoal', code: '11101' }, form: 'spool', grams: 1_000, quantity: 1, linePrice: 21.99 },
      { product: 'PETG HF', colour: { name: 'Black', code: '33102' }, form: 'refill', grams: 1_000, quantity: 3, linePrice: 59.97 },
    ])
  })

  it('names the shop the order came from', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_TEXT)?.vendor).toBe('bambu-lab')
  })

  it('takes the currency from the prices', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_TEXT)?.currency).toBe('EUR')
  })

  it('reads a German order with each line on one row and decimal commas', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_GERMAN_TEXT)?.lines).toEqual([
      { product: 'PLA Basic', colour: { name: 'Jade-Weiß', code: '10100' }, form: 'refill', grams: 1_000, quantity: 1, linePrice: 16.99 },
      { product: 'PLA Basic', colour: { name: 'Grau', code: '10103' }, form: 'spool', grams: 1_000, quantity: 2, linePrice: 39.98 },
    ])
  })

  it('reads a French order', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_FRENCH_TEXT)?.lines).toEqual([
      {
        product: 'PLA Basic',
        colour: { name: 'Blanc de jade', code: '10100' },
        form: 'refill',
        grams: 1_000,
        quantity: 2,
        linePrice: 33.98,
      },
      { product: 'PLA Matte', colour: { name: 'Anthracite', code: '11101' }, form: 'spool', grams: 1_000, quantity: 1, linePrice: 21.99 },
      { product: 'PETG HF', colour: { name: 'Noir', code: '33102' }, form: 'refill', grams: 1_000, quantity: 1, linePrice: 19.99 },
    ])
  })

  it('reads the HTML source of an order, taking the price after a struck-out one', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_HTML)?.lines).toEqual([
      { product: 'PLA Basic', colour: { name: 'Bambu Green', code: '10501' }, form: 'refill', grams: 1_000, quantity: 4, linePrice: 67.96 },
      { product: 'PLA Silk+', colour: { name: 'Gold', code: '13405' }, form: 'spool', grams: 1_000, quantity: 1, linePrice: 24.99 },
    ])
  })

  it('reads quoted-printable HTML source', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_QUOTED_PRINTABLE)?.lines).toEqual([
      { product: 'PLA Basic', colour: { name: 'Gray', code: '10103' }, form: 'refill', grams: 1_000, quantity: 2, linePrice: 33.98 },
    ])
  })

  it('leaves out an accessory without a colour code', () => {
    expect(parseOrderEmail(BAMBU_LAB_EU_TEXT)?.lines.some(({ product }) => product.includes('PEI'))).toBe(false)
  })

  it('does not take an address postcode for a colour', () => {
    expect(parseOrderEmail('Bambu Lab\nShipping address\nExample City 10115\n')).toBeUndefined()
  })

  it('recognises no order in an email from another shop', () => {
    expect(parseOrderEmail('Example Shop\nPLA × 1\nGray (10103) / 1 kg\n€20.00')).toBeUndefined()
  })

  it('recognises no order in text without filament lines', () => {
    expect(parseOrderEmail('Bambu Lab\nYour parcel is on its way')).toBeUndefined()
  })

  it('tries each given parser in turn', () => {
    const other: OrderParser = {
      vendor: 'bambu-lab',
      recognises: (lines) => lines.includes('Other shop'),
      parse: () => ({ lines: [{ product: 'Resin', quantity: 1 }] }),
    }
    expect(parseOrderEmail('Other shop', [other])?.lines).toEqual([{ product: 'Resin', quantity: 1 }])
  })
})

describe('parseOrderEmail on Shopify order confirmations', () => {
  it('reads each resin of a Formlabs order by its volume, leaving out the resin tank', () => {
    expect(parseOrderEmail(FORMLABS_EU_TEXT)).toEqual({
      vendor: 'formlabs',
      currency: 'EUR',
      lines: [
        { product: 'Grey Resin V5', kind: 'resin', millilitres: 1_000, quantity: 2, linePrice: 239.58 },
        { product: 'Clear Resin V4.1 (Form 3)', kind: 'resin', millilitres: 1_000, quantity: 1, linePrice: 181.5 },
      ],
    })
  })

  it('takes the currency of a Formlabs order in pounds', () => {
    expect(parseOrderEmail(FORMLABS_UK_TEXT)).toEqual({
      vendor: 'formlabs',
      currency: 'GBP',
      lines: [{ product: 'Grey Resin V5', kind: 'resin', millilitres: 1_000, quantity: 1, linePrice: 94.8 }],
    })
  })

  it('reads Elegoo filament by its colour name and resin by its mass, with decimal commas', () => {
    expect(parseOrderEmail(ELEGOO_EU_TEXT)).toEqual({
      vendor: 'elegoo',
      currency: 'EUR',
      lines: [
        { product: 'PLA Basic Refill', kind: 'filament', colour: { name: 'Cyan' }, form: 'refill', quantity: 2, linePrice: 24.98 },
        { product: 'PLA Basic Refill', kind: 'filament', colour: { name: 'Grey' }, form: 'spool', quantity: 1, linePrice: 14.49 },
        { product: 'ABS-Like Resin V3.0', kind: 'resin', colour: { name: 'Grey' }, grams: 1_000, quantity: 1, linePrice: 18.99 },
      ],
    })
  })

  it('reads a German Elegoo order', () => {
    expect(parseOrderEmail(ELEGOO_DE_TEXT)?.lines).toEqual([
      { product: 'PLA Basic Nachfüllpack', kind: 'filament', colour: { name: 'Grau' }, form: 'refill', quantity: 1, linePrice: 12.49 },
      { product: 'ABS-ähnliches Harz V3.0', kind: 'resin', colour: { name: 'Grau' }, grams: 1_000, quantity: 2, linePrice: 37.98 },
    ])
  })

  it('reads a title and its variant printed on one line', () => {
    expect(parseOrderEmail('Formlabs.com Store\nGrey Resin V5 - 5 L - Form 4 × 1\n€499.00\nTotal\n€499.00 EUR')?.lines).toEqual([
      { product: 'Grey Resin V5', kind: 'resin', millilitres: 5_000, quantity: 1, linePrice: 499 },
    ])
  })

  it('reads a unit price as the price of one', () => {
    expect(parseOrderEmail('ELEGOO EU\n2x PLA Matte - Slate Grey €11,99 each\nTotal\n€23,98 EUR')?.lines).toEqual([
      { product: 'PLA Matte', kind: 'filament', colour: { name: 'Slate Grey' }, quantity: 2, linePrice: 23.98 },
    ])
  })

  it('reads a filament weight from the title when the variant states none', () => {
    expect(parseOrderEmail('ELEGOO EU\nPLA Basic 2KG × 1\nGrey\n€24,00\nTotal\n€24,00 EUR')?.lines).toEqual([
      { product: 'PLA Basic 2KG', kind: 'filament', colour: { name: 'Grey' }, grams: 2_000, quantity: 1, linePrice: 24 },
    ])
  })

  it('takes the variant’s filament weight over the title’s', () => {
    expect(parseOrderEmail('ELEGOO EU\nPLA Basic 2KG × 1\nGrey / 1KG\n€12,00\nTotal\n€12,00 EUR')?.lines?.[0].grams).toBe(1_000)
  })

  it('reads filament named only by its material', () => {
    expect(
      parseOrderEmail('ELEGOO EU\nPAHT-CF × 1\nBlack / 1KG\n€39,99\nPA6-GF × 1\nNatural / 1KG\n€35,99\nTotal\n€75,98 EUR')?.lines,
    ).toEqual([
      { product: 'PAHT-CF', kind: 'filament', colour: { name: 'Black' }, grams: 1_000, quantity: 1, linePrice: 39.99 },
      { product: 'PA6-GF', kind: 'filament', colour: { name: 'Natural' }, grams: 1_000, quantity: 1, linePrice: 35.99 },
    ])
  })

  it('leaves out accessories whose names only start like a material', () => {
    expect(
      parseOrderEmail(
        'ELEGOO EU\nPEI Spring Steel Sheet × 1\n€29,99\nPack of Nozzles × 1\n€9,99\nPart Cooling Fan × 1\n€5,99\nTotal\n€45,97 EUR',
      ),
    ).toBeUndefined()
  })

  it('leaves out printers, build platforms, and other parts', () => {
    expect(
      parseOrderEmail('Formlabs.com Store\nForm 4 Build Platform × 1\n€99.00\nForm 4 × 1\n€4,499.00\nTotal\n€4,598.00 EUR'),
    ).toBeUndefined()
  })
})

describe('orderEmailLines', () => {
  it('drops a line far longer than any order line, so parsing stays fast', () => {
    expect(orderEmailLines(`${'1'.repeat(40_000)}\nGray 10103`)).toEqual(['Gray 10103'])
  })

  it('keeps text after characters whose lower case is longer', () => {
    expect(orderEmailLines('<div>İstanbul</div><div>Gray 10103</div>')).toEqual(['İstanbul', 'Gray 10103'])
  })

  it('leaves no markup when tags are nested to survive one pass of stripping', () => {
    const lines = orderEmailLines(
      '<html><body><scr<script>x</script>ipt>alert(1)</script><!<!--x-->-- y -->Gray 10103</body></html><script',
    )
    expect(lines.join('\n')).not.toMatch(/[<>]/)
  })

  it('turns HTML into its text, a line per block', () => {
    expect(orderEmailLines('<p>One&nbsp;&amp; two</p><div>Three<br>Four</div>')).toEqual(['One & two', 'Three', 'Four'])
  })

  it('drops styles and scripts', () => {
    expect(orderEmailLines('<style>p{}</style><script>x()</script><p>Text</p>')).toEqual(['Text'])
  })

  it('decodes numeric entities', () => {
    expect(orderEmailLines('<p>&#8364;5 &#x00D7; 2</p>')).toEqual(['€5 × 2'])
  })
})

describe('moneyIn', () => {
  it('reads a symbol before the amount', () => {
    expect(moneyIn('€33.98')).toEqual([{ amount: 33.98, currency: 'EUR' }])
  })

  it('reads a decimal comma and a symbol after the amount', () => {
    expect(moneyIn('16,99 €')).toEqual([{ amount: 16.99, currency: 'EUR' }])
  })

  it('reads thousands separators', () => {
    expect(moneyIn('1.234,56 €')).toEqual([{ amount: 1_234.56, currency: 'EUR' }])
  })

  it('reads an ISO code', () => {
    expect(moneyIn('Total GBP 45.00')).toEqual([{ amount: 45, currency: 'GBP' }])
  })

  it('does not read a quantity before a price as money', () => {
    expect(moneyIn('× 2 €33.98')).toEqual([{ amount: 33.98, currency: 'EUR' }])
  })

  it('reads a discount as negative', () => {
    expect(moneyIn('Discount -€5.00')).toEqual([{ amount: -5, currency: 'EUR' }])
  })
})
