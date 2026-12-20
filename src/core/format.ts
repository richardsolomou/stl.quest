import { DEFAULT_LOCALE, messagesFor, type Locale } from './i18n'

export function formatBytes(bytes: number, locale: Locale = DEFAULT_LOCALE) {
  const units = messagesFor(locale).common.byteUnits
  let value = bytes
  let unit = 0
  while (value >= 1_000 && unit < units.length - 1) {
    value /= 1_000
    unit++
  }
  // Rounding can reach the next unit, so a hair under 1 GB reads as 1.0 GB rather than 1000.0 MB.
  if (unit < units.length - 1 && Number(value.toFixed(unit ? 1 : 0)) >= 1_000) {
    value /= 1_000
    unit++
  }
  const digits = unit ? 1 : 0
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false })
  return `${number.format(value)} ${units[unit]}`
}

export function formatDate(value: number, locale: Locale) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(value)
}

export function formatDateTime(value: number, locale: Locale) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(value)
}

/** A length of time in the largest unit that keeps it readable: minutes under an hour, hours under two days, else days. */
export function formatSpan(milliseconds: number, locale: Locale) {
  const minutes = milliseconds / 60_000
  const [value, unit] = minutes < 60 ? [Math.round(minutes), 'minute'] : minutes < 2_880 ? [minutes / 60, 'hour'] : [minutes / 1_440, 'day']
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(value)
}
