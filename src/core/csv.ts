/**
 * Rows as CSV (RFC 4180): fields with a comma, quote, or line break are quoted, and a text field a spreadsheet would
 * read as a formula is prefixed with an apostrophe, since names in it are typed by users.
 */
export function toCsv(rows: (string | number)[][]) {
  return rows.map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n'
}

function csvField(value: string | number) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}
