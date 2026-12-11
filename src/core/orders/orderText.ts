import { PRICE_CALCULATOR_CURRENCIES, type PriceCalculatorCurrency } from '../priceCalculator'

/** A pasted email this long is refused before it is read; order confirmations are far smaller. */
export const MAX_ORDER_EMAIL_LENGTH = 200_000
// Order lines are short; anything longer is markup or noise, and the money and colour patterns slow down on it.
const MAX_ORDER_LINE_LENGTH = 1_000

// Tags that start a new line in the text an email shows, and elements whose content it never shows.
const BLOCK_TAGS = new Set([
  'br',
  'p',
  'div',
  'tr',
  'td',
  'th',
  'li',
  'ul',
  'ol',
  'table',
  'tbody',
  'thead',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'header',
  'footer',
  'center',
  'blockquote',
])
const HIDDEN_TAG_ENDS: Record<string, RegExp> = { head: /<\/head/i, style: /<\/style/i, script: /<\/script/i, title: /<\/title/i }
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  euro: '€',
  pound: '£',
  times: '×',
  ndash: '–',
  mdash: '—',
  middot: '·',
  shy: '',
  zwnj: '',
  copy: '©',
}

// Built from a string, since a formatter would turn the escapes into invisible characters.
const ZERO_WIDTH = new RegExp(String.raw`[\u200B-\u200D\uFEFF]`, 'g')

/**
 * The text of a pasted email, one trimmed line each, empty lines dropped. Copying a message from a mail app gives
 * plain text; pasting its source gives HTML, possibly quoted-printable, which is reduced to the text it shows.
 */
export function orderEmailLines(pasted: string) {
  let text = pasted.slice(0, MAX_ORDER_EMAIL_LENGTH)
  if (/=\r?\n|=3D|=E2=82=AC/i.test(text)) text = decodeQuotedPrintable(text)
  if (/<\/?(?:html|body|table|div|td|p|br|span)\b/i.test(text)) text = htmlText(text)
  return text
    .split(/\r?\n/)
    .map((line) => line.replaceAll(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim())
    .filter((line) => line && line.length <= MAX_ORDER_LINE_LENGTH)
}

/**
 * The text an HTML email shows, read in one pass: markup, comments, and hidden elements are skipped rather than
 * removed with patterns, so nothing nested can reassemble into a tag, and the result is only ever plain text.
 */
function htmlText(html: string) {
  let text = ''
  let at = 0
  while (at < html.length) {
    const open = html.indexOf('<', at)
    if (open < 0) {
      text += flat(html.slice(at))
      break
    }
    text += flat(html.slice(at, open))
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4)
      at = close < 0 ? html.length : close + 3
      continue
    }
    const close = html.indexOf('>', open + 1)
    if (close < 0) break
    const name = /^\/?\s*([a-z][a-z0-9]*)/i.exec(html.slice(open + 1, close))?.[1]?.toLowerCase() ?? ''
    const closing = html[open + 1] === '/'
    at = close + 1
    const hiddenEnd = closing ? undefined : HIDDEN_TAG_ENDS[name]
    if (hiddenEnd) {
      const found = html.slice(at).search(hiddenEnd)
      const end = found < 0 ? -1 : at + found
      const endClose = end < 0 ? -1 : html.indexOf('>', end)
      at = endClose < 0 ? html.length : endClose + 1
    } else if (BLOCK_TAGS.has(name)) text += '\n'
  }
  // Malformed markup can leave a lone bracket behind as text, which an order line never needs.
  return decodeEntities(text.replace(/[<>]/g, ''))
}

/** An HTML source's own line breaks show as spaces; only block tags break lines. */
function flat(source: string) {
  return source.replace(/\r?\n/g, ' ')
}

function decodeEntities(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[name.toLowerCase()] ?? entity
  })
}

/** Quoted-printable bytes decoded as UTF-8, with soft line breaks joined. */
function decodeQuotedPrintable(text: string) {
  const joined = text.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let index = 0; index < joined.length; index += 1) {
    const hex = joined[index] === '=' ? joined.slice(index + 1, index + 3) : ''
    if (/^[\da-f]{2}$/i.test(hex)) {
      bytes.push(Number.parseInt(hex, 16))
      index += 2
    } else {
      bytes.push(...new TextEncoder().encode(joined[index]))
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

export type Money = { amount: number; currency?: PriceCalculatorCurrency }

const SYMBOLS: [RegExp, PriceCalculatorCurrency][] = [
  [/€/, 'EUR'],
  [/£/, 'GBP'],
  [/CHF/, 'CHF'],
  [/zł/i, 'PLN'],
  [/Kč/, 'CZK'],
  [/C\$|CA\$/, 'CAD'],
  [/A\$|AU\$/, 'AUD'],
  [/NZ\$/, 'NZD'],
  [/US\$|\$/, 'USD'],
  [/¥/, 'JPY'],
]
const CODES = PRICE_CALCULATOR_CURRENCIES.join('|')
const NUMBER = String.raw`\d{1,3}(?:[ .,']\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`
const SIGN = String.raw`(?:${CODES}|[€£$¥]|CHF|zł|Kč|[A-Z]{1,2}\$)`
const MONEY = new RegExp(
  String.raw`(-?)\s*(${SIGN})\s?(${NUMBER})(?:\s?(${CODES})\b)?|(-?)(${NUMBER})\s?(${SIGN})(?!\s?\d)(?:\s?(${CODES})\b)?`,
  'g',
)

/** Every amount of money a line states, in order, each with the currency its symbol or code names. */
export function moneyIn(line: string): Money[] {
  return [...line.matchAll(MONEY)].map((match) => {
    const [, signBefore, symbolBefore, numberBefore, codeBefore, signAfter, numberAfter, symbolAfter, codeAfter] = match
    const amount = parseAmount(numberBefore ?? numberAfter) * ((signBefore ?? signAfter) === '-' ? -1 : 1)
    const currency = currencyOf(codeBefore ?? codeAfter ?? symbolBefore ?? symbolAfter)
    return { amount, ...(currency && { currency }) }
  })
}

function currencyOf(sign: string): PriceCalculatorCurrency | undefined {
  const code = PRICE_CALCULATOR_CURRENCIES.find((currency) => currency === sign)
  return code ?? SYMBOLS.find(([symbol]) => symbol.test(sign))?.[1]
}

/** `1.234,56`, `1,234.56`, `12,99`, and `12.99` alike: the last separator followed by one or two digits is the decimal point. */
function parseAmount(text: string) {
  const decimal = /[.,](\d{1,2})$/.exec(text)
  const whole = (decimal ? text.slice(0, -decimal[0].length) : text).replace(/\D/g, '')
  return Number(`${whole || '0'}.${decimal?.[1] ?? '0'}`)
}

/** Text compared without case, accents, punctuation, or the British and American spellings of grey. */
export function normalizedWords(text: string) {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\bgrey\b/g, 'gray')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/** Words that mark a stated price as the price of one unit rather than of the whole line. */
export const EACH = /\b(each|pro stück|chacun|l'unité|unit price|stückpreis|prix unitaire)\b/i

/** A line that starts an order's totals, where its product lines end. */
export const TOTALS =
  /^(sub-?total|zwischensumme|sous-total|total|gesamt|summe|shipping|versand|livraison|expédition|tax(es)?|steuer|mwst|tva|vat|discount|rabatt|remise|réduction|payment|zahlung|paiement)\b/i

/** How many of a product a line orders, such as "× 2", "x2", "Qty: 2", or a leading "2x". */
export function quantityIn(line: string) {
  const match =
    /×\s*(\d{1,3})\b/.exec(line) ??
    /(?:^|\s)x\s?(\d{1,3})(?:\s|$)/i.exec(line) ??
    /\b(?:qty|quantity|menge|anzahl|quantité|qté)\s*[:.]?\s*(\d{1,3})\b/i.exec(line) ??
    /^(\d{1,3})\s*[×x]\s/i.exec(line)
  const quantity = match ? Number(match[1]) : undefined
  return quantity && quantity > 0 ? quantity : undefined
}

/** The mass a text states, in grams. */
export function gramsIn(text: string) {
  const match = /(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i.exec(text)
  if (!match) return undefined
  const value = Number(match[1].replace(',', '.'))
  return Math.round(match[2].toLowerCase() === 'kg' ? value * 1_000 : value) || undefined
}

/** The volume a text states, in millilitres. */
export function millilitresIn(text: string) {
  const match = /(\d+(?:[.,]\d+)?)\s*(ml|l|lit(?:er|re)s?)\b/i.exec(text)
  if (!match) return undefined
  const value = Number(match[1].replace(',', '.'))
  return Math.round(match[2].toLowerCase() === 'ml' ? value : value * 1_000) || undefined
}

/** Whether a filament comes as a refill, without a reusable spool, or on a spool. */
export function formIn(text: string): 'refill' | 'spool' | undefined {
  if (/refill|nachfüll|recharge|\b(without|ohne|sans)\s+(spool|spule|bobine)/i.test(text)) return 'refill'
  if (/spool|spule|bobine/i.test(text)) return 'spool'
  return undefined
}

export function stripMoney(text: string) {
  return text.replace(/-?\s*(?:[€£$¥]|CHF|EUR|USD|GBP)\s?\d[\d.,' ]*|\d[\d.,' ]*\s?(?:[€£$¥]|CHF|EUR|USD|GBP)/g, ' ')
}

export function stripQuantity(text: string) {
  return text
    .replace(/^\d{1,3}\s*[×x]\s/i, ' ')
    .replace(/\s*×\s*\d{1,3}\b/g, ' ')
    .replace(/(?:^|\s)x\s?\d{1,3}(?=\s|$)/gi, ' ')
    .replace(/\b(?:qty|quantity|menge|anzahl|quantité|qté)\s*[:.]?\s*\d{1,3}\b/gi, ' ')
    .replace(/\s+/g, ' ')
}
