import { describe, expect, it } from 'vitest'
import { messagesFor } from '../../../core/i18n'
import type { ProductionReport } from '../../../core/report'
import { reportTables, tableCsv, tableFileName } from './tables'

const HOUR = 3_600_000
const period = { from: new Date(2026, 10, 20).getTime(), to: new Date(2026, 11, 20).getTime() }

const report: ProductionReport = {
  period,
  throughput: { requests: 3, copies: 4, copiesPerDay: 0.13 },
  sources: [{ source: 'board', requests: 3 }],
  leadTime: {
    firstReady: { median: 36 * HOUR, p90: 72 * HOUR, count: 2 },
    stages: [
      { status: 'todo', spread: { median: 30 * 60_000, p90: HOUR, count: 4 } },
      { status: 'up_next', spread: undefined },
    ],
  },
  printers: [
    { id: 'x1c', name: '=X1C, bay 2', hours: 12.345, runs: 4, failedRuns: 1, failureRate: 0.25, utilisation: 12.345 / 720 },
    { id: 'mk4', name: 'MK4', hours: 0, runs: 0, failedRuns: 0 },
    { id: 'idle', name: 'Untracked' },
  ],
  value: { quoted: 0, estimated: 0, unpricedCopies: 0, otherCurrencies: [], otherCostCurrencies: [] },
}

describe('reportTables', () => {
  const tables = reportTables(report, messagesFor('en'), 'en')

  it('shows lead times in readable units and a dash where nothing was counted', () => {
    expect(tables['lead-time'].rows.map((row) => row.cells)).toEqual([
      ['Request to first copy Ready', '36 hr', '3 days', '2'],
      ['Request to every copy Ready', '—', '—', '0'],
      ['Time in Queue', '30 min', '1 hr', '4'],
      ['Time in Up next', '—', '—', '0'],
    ])
  })

  it('shows a dash for printer figures that are unavailable, never a zero', () => {
    expect(tables.printers.rows.map((row) => row.cells)).toEqual([
      ['=X1C, bay 2', '12.3', '4', '1', '25%', '2%'],
      ['MK4', '0', '0', '0', '—', '—'],
      ['Untracked', '—', '—', '—', '—', '—'],
    ])
  })

  it('writes each table as CSV with times in hours, shares as fractions, and unavailable figures empty', () => {
    expect(tableCsv(tables['lead-time']).split('\r\n')).toEqual([
      'Measure,Median (Hours),90th percentile (Hours),Counted',
      'Request to first copy Ready,36,72,2',
      'Request to every copy Ready,,,0',
      'Time in Queue,0.5,1,4',
      'Time in Up next,,,0',
      '',
    ])
    expect(tableCsv(tables.printers).split('\r\n')).toEqual([
      'Printer,Hours,Runs,Failed runs,Failure rate,Utilisation',
      `"'=X1C, bay 2",12.35,4,1,0.25,0.0171`,
      'MK4,0,0,0,,',
      'Untracked,,,,,',
      '',
    ])
    expect(tableCsv(tables.sources)).toBe('Source,Requests\r\nBoard,3\r\n')
  })

  it('names the file after the table and the first and last days of the period', () => {
    expect(tableFileName(tables.printers, period)).toBe('stl-quest-printers-2026-11-20-to-2026-12-19.csv')
  })
})
