import { toCsv } from '../../../core/csv'
import { formatSpan } from '../../../core/format'
import { statusText, type Locale, type Messages } from '../../../core/i18n'
import type { ProductionReport, Spread } from '../../../core/report'
import { dayString } from '../../../core/spend'
import { formatNumber } from '../priceCalculator/format'

/** `wide` columns are left out on phones, where the rest still fit; the CSV always has every column. */
export type ReportColumn = { label: string; csvLabel?: string; numeric?: boolean; wide?: boolean }
/** One row as shown on the page and as written to the CSV, where times are hours and shares are fractions. */
export type ReportRow = { key: string; cells: string[]; values: (string | number)[] }
export type ReportTableId = 'lead-time' | 'printers' | 'sources'
export type ReportTable = { id: ReportTableId; columns: ReportColumn[]; rows: ReportRow[] }

const HOUR = 3_600_000

/** The report's tables, each the one source of what its section shows and what its CSV holds. */
export function reportTables(report: ProductionReport, t: Messages, locale: Locale): Record<ReportTableId, ReportTable> {
  const copy = t.report
  const hours = (label: string) => `${label} (${copy.csv.hours})`
  // A small share that rounds to nothing still ran, so it reads as under 1% rather than a zero.
  const percent = (fraction: number) =>
    fraction > 0 && fraction < 0.005 ? `<${formatNumber(1, locale, 0)}%` : `${formatNumber(fraction * 100, locale, 0)}%`
  const spreadRow = (key: string, measure: string, spread: Spread | undefined): ReportRow => ({
    key,
    cells: [
      measure,
      spread ? formatSpan(spread.median, locale) : copy.none,
      spread ? formatSpan(spread.p90, locale) : copy.none,
      formatNumber(spread?.count ?? 0, locale),
    ],
    values: [measure, spread ? round(spread.median / HOUR) : '', spread ? round(spread.p90 / HOUR) : '', spread?.count ?? 0],
  })
  return {
    'lead-time': {
      id: 'lead-time',
      columns: [
        { label: copy.leadTime.measure },
        { label: copy.leadTime.median, csvLabel: hours(copy.leadTime.median), numeric: true },
        { label: copy.leadTime.p90, csvLabel: hours(copy.leadTime.p90), numeric: true },
        { label: copy.leadTime.count, numeric: true, wide: true },
      ],
      rows: [
        spreadRow('first-ready', copy.leadTime.firstReady, report.leadTime.firstReady),
        spreadRow('all-ready', copy.leadTime.allReady, report.leadTime.allReady),
        ...report.leadTime.stages.map(({ status, spread }) =>
          spreadRow(`stage:${status}`, copy.leadTime.stage(statusText(t, 'label', status)), spread),
        ),
      ],
    },
    printers: {
      id: 'printers',
      columns: [
        { label: copy.printers.printer },
        { label: copy.printers.hours, numeric: true },
        { label: copy.printers.runs, numeric: true, wide: true },
        { label: copy.printers.failedRuns, numeric: true, wide: true },
        { label: copy.printers.failureRate, numeric: true },
        { label: copy.printers.utilisation, numeric: true },
      ],
      rows: report.printers.map((printer) => {
        const shown = (value: number | undefined, show: (value: number) => string) => (value === undefined ? copy.none : show(value))
        return {
          key: printer.id,
          cells: [
            printer.name,
            shown(printer.hours, (value) => formatNumber(value, locale, 1)),
            shown(printer.runs, (value) => formatNumber(value, locale)),
            shown(printer.failedRuns, (value) => formatNumber(value, locale)),
            shown(printer.failureRate, percent),
            shown(printer.utilisation, percent),
          ],
          values: [
            printer.name,
            optional(printer.hours, (value) => round(value)),
            optional(printer.runs),
            optional(printer.failedRuns),
            optional(printer.failureRate, (value) => round(value, 4)),
            optional(printer.utilisation, (value) => round(value, 4)),
          ],
        }
      }),
    },
    sources: {
      id: 'sources',
      columns: [{ label: copy.sources.source }, { label: copy.sources.requests, numeric: true }],
      rows: report.sources.map(({ source, requests }) => ({
        key: source,
        cells: [copy.sources[source], formatNumber(requests, locale)],
        values: [copy.sources[source], requests],
      })),
    },
  }
}

export function tableCsv(table: ReportTable) {
  return toCsv([table.columns.map((column) => column.csvLabel ?? column.label), ...table.rows.map((row) => row.values)])
}

/** The CSV's file name: the table and the period's first and last days. */
export function tableFileName(table: ReportTable, period: { from: number; to: number }) {
  return `stl-quest-${table.id}-${dayString(period.from)}-to-${dayString(period.to - 1)}.csv`
}

/** A figure for the CSV, or an empty field when it is unavailable. */
function optional(value: number | undefined, write: (figure: number) => number = (figure) => figure) {
  return value === undefined ? '' : write(value)
}

function round(value: number, digits = 2) {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
