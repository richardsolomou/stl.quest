import { describe, expect, it } from 'vitest'
import type { Consumable } from './consumables'
import {
  copyTimeline,
  previousPeriod,
  productionReport,
  reportPeriod,
  spread,
  type CopyStageChange,
  type ReportInput,
  type ReportRequest,
} from './report'
import type { UsageEvent } from './usage'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const first = { from: 10 * DAY, to: 20 * DAY }
const second = { from: 20 * DAY, to: 30 * DAY }

const pla: Consumable = { id: 'pla', kind: 'filament', name: 'PLA', pricePerKg: 20 }
const ipa: Consumable = { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 10 }
const nozzle: Consumable = {
  id: 'nozzle',
  kind: 'part',
  name: 'Nozzle',
  printType: 'filament',
  price: 10,
  lifespan: 100,
  lifespanUnit: 'hours',
}

function request(id: string, createdAt: number, counts: Record<string, number>, overrides: Partial<ReportRequest> = {}): ReportRequest {
  return { id, createdAt, source: 'board', counts, ...overrides }
}

function change(requestId: string, from: string, to: string | undefined, copies: number, at: number): CopyStageChange {
  return { requestId, from, ...(to && { to }), copies, at }
}

let next = 0
function usage(overrides: Partial<UsageEvent> = {}): UsageEvent {
  next++
  return {
    id: `event-${next}`,
    transactionId: `transaction-${next}`,
    stage: 'printing',
    kind: 'use',
    amount: 60,
    unit: 'minute',
    currency: 'EUR',
    createdAt: 12 * DAY,
    ...overrides,
  }
}

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    requests: [],
    changes: [],
    usage: [],
    printers: [],
    consumables: [pla, ipa, nozzle],
    currency: 'EUR',
    logStartedAt: 0,
    usageTracked: true,
    ...overrides,
  }
}

describe('productionReport throughput', () => {
  it('counts requests received and copies that reached Ready in the period, per day', () => {
    const report = productionReport(
      input({
        requests: [request('a', 11 * DAY, { done: 4 }), request('b', 5 * DAY, { done: 2 }), request('c', 21 * DAY, { todo: 1 })],
        changes: [change('a', 'todo', 'done', 4, 12 * DAY), change('b', 'todo', 'done', 2, 13 * DAY)],
      }),
      first,
    )

    expect(report.throughput).toEqual({ requests: 1, copies: 6, copiesPerDay: 0.6 })
    expect(report.sources).toEqual([{ source: 'board', requests: 1 }])
  })

  it('counts a copy once in a period however often it goes back from Ready and returns, and deleting it takes nothing back', () => {
    const report = productionReport(
      input({
        requests: [request('a', 11 * DAY, { done: 2 })],
        changes: [
          change('a', 'todo', 'done', 3, 12 * DAY),
          change('a', 'done', 'post_processing', 1, 13 * DAY),
          change('a', 'post_processing', 'done', 1, 14 * DAY),
          change('a', 'done', 'in_progress', 2, 15 * DAY),
          change('a', 'in_progress', 'done', 2, 16 * DAY),
          change('a', 'done', undefined, 1, 17 * DAY),
        ],
      }),
      first,
    )

    expect(report.throughput.copies).toBe(3)
  })

  it('counts a copy again in a later period when it first reaches Ready there again', () => {
    const changes = [
      change('a', 'todo', 'done', 2, 12 * DAY),
      change('a', 'done', 'in_progress', 1, 21 * DAY),
      change('a', 'in_progress', 'done', 1, 22 * DAY),
    ]
    const requests = [request('a', 11 * DAY, { done: 2 })]

    expect(productionReport(input({ requests, changes }), first).throughput.copies).toBe(2)
    expect(productionReport(input({ requests, changes }), second).throughput.copies).toBe(1)
  })

  it('keeps counting the copies a deleted print finished, as unpriced', () => {
    const report = productionReport(
      input({
        requests: [request('a', 11 * DAY, { done: 1 }, { value: { amount: 10, currency: 'EUR', basis: 'quoted' } })],
        changes: [
          change('a', 'todo', 'done', 1, 12 * DAY),
          change('gone', 'todo', 'done', 2, 13 * DAY),
          change('gone', 'done', undefined, 2, 14 * DAY),
        ],
      }),
      first,
    )

    expect(report.throughput.copies).toBe(3)
    expect(report.value).toMatchObject({ finished: 10, quoted: 10, unpricedCopies: 2 })
  })

  it('has no copies for a period that ended before the log began, rather than none finished', () => {
    const report = productionReport(input({ logStartedAt: 25 * DAY }), first)

    expect(report.throughput).toEqual({ requests: 0 })
    expect(report.value.finished).toBeUndefined()
    expect(productionReport(input({ logStartedAt: undefined }), first).throughput.copies).toBeUndefined()
    expect(productionReport(input({ logStartedAt: 15 * DAY }), first).throughput).toEqual({ requests: 0, copies: 0, copiesPerDay: 0 })
  })
})

describe('productionReport lead time', () => {
  // Three copies: one reaches Ready on day 12, the other two on day 22, so the request finishes across two periods.
  const split = input({
    requests: [request('a', 5 * DAY, { done: 3 })],
    changes: [
      change('a', 'todo', 'done', 1, 12 * DAY),
      change('a', 'todo', 'in_progress', 2, 18 * DAY),
      change('a', 'in_progress', 'done', 2, 22 * DAY),
    ],
  })

  it('counts the first copy reaching Ready in the period it did, and the last in the period it did', () => {
    const before = productionReport(split, first)
    const after = productionReport(split, second)

    expect(before.throughput.copies).toBe(1)
    expect(before.leadTime.firstReady).toEqual({ median: 7 * DAY, p90: 7 * DAY, count: 1 })
    expect(before.leadTime.allReady).toBeUndefined()
    expect(after.throughput.copies).toBe(2)
    expect(after.leadTime.firstReady).toBeUndefined()
    expect(after.leadTime.allReady).toEqual({ median: 17 * DAY, p90: 17 * DAY, count: 1 })
  })

  it('times each stage by the stays that ended in the period', () => {
    const before = productionReport(split, first)
    const after = productionReport(split, second)

    expect(before.leadTime.stages).toEqual([
      { status: 'todo', spread: { median: 13 * DAY, p90: 13 * DAY, count: 3 } },
      { status: 'up_next', spread: undefined },
      { status: 'in_progress', spread: undefined },
      { status: 'post_processing', spread: undefined },
    ])
    expect(after.leadTime.stages.find((stage) => stage.status === 'in_progress')?.spread).toEqual({
      median: 4 * DAY,
      p90: 4 * DAY,
      count: 2,
    })
  })

  it('leaves out requests whose log does not explain where their copies are, but still counts their finished copies', () => {
    const report = productionReport(
      input({ requests: [request('old', 1 * DAY, { done: 3 })], changes: [change('old', 'in_progress', 'done', 2, 12 * DAY)] }),
      first,
    )

    expect(report.throughput.copies).toBe(2)
    expect(report.leadTime.firstReady).toBeUndefined()
    expect(report.leadTime.stages.every((stage) => stage.spread === undefined)).toBe(true)
  })
})

describe('copyTimeline', () => {
  it('moves the copies that waited longest first', () => {
    const timeline = copyTimeline(request('a', 0, { done: 2 }), [
      change('a', 'todo', 'up_next', 1, 1 * HOUR),
      change('a', 'todo', 'up_next', 1, 3 * HOUR),
      change('a', 'up_next', 'done', 1, 4 * HOUR),
      change('a', 'up_next', 'done', 1, 10 * HOUR),
    ])

    expect(timeline?.stays).toEqual([
      { status: 'todo', enteredAt: 0, leftAt: 1 * HOUR },
      { status: 'todo', enteredAt: 0, leftAt: 3 * HOUR },
      { status: 'up_next', enteredAt: 1 * HOUR, leftAt: 4 * HOUR },
      { status: 'up_next', enteredAt: 3 * HOUR, leftAt: 10 * HOUR },
    ])
    expect(timeline?.firstReadyAt).toBe(4 * HOUR)
    expect(timeline?.allReadyAt).toBe(10 * HOUR)
  })

  it('cannot explain a change that takes copies its stage does not hold yet', () => {
    const timeline = copyTimeline(request('a', 0, { in_progress: 1 }), [
      change('a', 'up_next', 'in_progress', 1, HOUR),
      change('a', 'todo', 'up_next', 1, 2 * HOUR),
    ])

    expect(timeline).toBeUndefined()
  })

  it('counts copies added after the request was made as waiting since it was made', () => {
    expect(copyTimeline(request('a', 0, { todo: 2, done: 1 }), [change('a', 'todo', 'done', 1, HOUR)])?.stays).toEqual([
      { status: 'todo', enteredAt: 0, leftAt: HOUR },
    ])
  })

  it('counts copies the log added as waiting since they were added, and the request all Ready once they are', () => {
    const timeline = copyTimeline(request('a', 0, { done: 3 }), [
      change('a', 'todo', 'done', 2, HOUR),
      { requestId: 'a', to: 'todo', copies: 1, at: 5 * HOUR },
      change('a', 'todo', 'done', 1, 6 * HOUR),
    ])

    expect(timeline?.stays).toEqual([
      { status: 'todo', enteredAt: 0, leftAt: HOUR },
      { status: 'todo', enteredAt: 0, leftAt: HOUR },
      { status: 'todo', enteredAt: 5 * HOUR, leftAt: 6 * HOUR },
    ])
    expect(timeline).toMatchObject({ firstReadyAt: HOUR, allReadyAt: 6 * HOUR })
  })

  it('finishes a request again only when it is all Ready again', () => {
    const timeline = copyTimeline(request('a', 0, { done: 2 }), [
      change('a', 'todo', 'done', 2, 1 * HOUR),
      change('a', 'done', 'todo', 1, 2 * HOUR),
      change('a', 'todo', 'done', 1, 5 * HOUR),
    ])

    expect(timeline?.firstReadyAt).toBe(1 * HOUR)
    expect(timeline?.allReadyAt).toBe(5 * HOUR)
  })

  it('leaves deleted copies out of the stays and of being all Ready', () => {
    const timeline = copyTimeline(request('a', 0, { done: 1 }), [
      change('a', 'todo', 'done', 1, 1 * HOUR),
      change('a', 'todo', undefined, 1, 2 * HOUR),
    ])

    expect(timeline?.stays).toEqual([{ status: 'todo', enteredAt: 0, leftAt: 1 * HOUR }])
    expect(timeline?.allReadyAt).toBe(2 * HOUR)
  })

  it('cannot explain a request with copies past the first stage the log never moved there', () => {
    expect(copyTimeline(request('a', 0, { up_next: 1, done: 1 }), [change('a', 'up_next', 'done', 1, HOUR)])).toBeUndefined()
  })
})

describe('productionReport printers', () => {
  const printers = [
    { id: 'x1c', name: 'X1C', archived: false },
    { id: 'mk4', name: 'MK4', archived: false },
    { id: 'old', name: 'Old Ender', archived: true },
  ]

  it('sums hours, runs, failures, and utilisation per printer, listing printers with no runs and dropping archived idle ones', () => {
    const report = productionReport(
      input({
        printers,
        usage: [
          // One plate of two prints: one run.
          usage({ printerId: 'x1c', plateId: 'plate-1', transactionId: 'p1', amount: 120 }),
          usage({ printerId: 'x1c', plateId: 'plate-1', transactionId: 'p1', amount: 60 }),
          // A failed plate.
          usage({ printerId: 'x1c', plateId: 'plate-2', transactionId: 'p2', amount: 60, outcome: 'failed' }),
          // Three copies printed from a step sheet: three runs.
          usage({ printerId: 'x1c', copies: 3, amount: 240 }),
          // Nozzle wear by the minute is the part's, not more printer time.
          usage({ printerId: 'x1c', consumableId: 'nozzle', amount: 240 }),
          // Outside the period, and undone.
          usage({ printerId: 'x1c', createdAt: 25 * DAY }),
          usage({ printerId: 'x1c', undoneAt: 13 * DAY }),
        ],
      }),
      first,
    )

    expect(report.printers).toEqual([
      { id: 'x1c', name: 'X1C', hours: 8, runs: 5, failedRuns: 1, failureRate: 0.2, utilisation: 8 / 240 },
      { id: 'mk4', name: 'MK4', hours: 0, runs: 0, failedRuns: 0 },
    ])
  })

  it('lists printers without figures when no usage was recorded to read them from', () => {
    const report = productionReport(input({ printers, usageTracked: false }), first)

    expect(report.printers).toEqual([
      { id: 'x1c', name: 'X1C' },
      { id: 'mk4', name: 'MK4' },
    ])
    expect(productionReport(input({ printers, usageTracked: false, usage: [usage({ printerId: 'mk4' })] }), first).printers[0]).toEqual({
      id: 'mk4',
      name: 'MK4',
      hours: 1,
      runs: 1,
      failedRuns: 0,
      failureRate: 0,
      utilisation: 1 / 240,
    })
  })

  it('counts a plate as failed only when everything on it failed', () => {
    const report = productionReport(
      input({
        printers,
        usage: [
          usage({ printerId: 'mk4', plateId: 'plate-1', transactionId: 'p1', outcome: 'failed' }),
          usage({ printerId: 'mk4', plateId: 'plate-1', transactionId: 'p1' }),
        ],
      }),
      first,
    )

    expect(report.printers.find((printer) => printer.id === 'mk4')).toMatchObject({ runs: 1, failedRuns: 0, failureRate: 0 })
  })

  it('keeps an archived printer that ran in the period', () => {
    const report = productionReport(input({ printers, usage: [usage({ printerId: 'old' })] }), first)

    expect(report.printers.map((printer) => printer.id)).toEqual(['old', 'mk4', 'x1c'])
  })
})

describe('productionReport value', () => {
  it('values finished copies by their charge or estimate against what printing cost in the period', () => {
    const report = productionReport(
      input({
        requests: [
          request('quoted', 11 * DAY, { done: 2 }, { value: { amount: 15, currency: 'EUR', basis: 'quoted' } }),
          request('estimated', 11 * DAY, { done: 3 }, { value: { amount: 4, currency: 'EUR', basis: 'estimated' } }),
          request('dollars', 11 * DAY, { done: 2 }, { value: { amount: 25, currency: 'USD', basis: 'quoted' } }),
          request('unpriced', 11 * DAY, { done: 1 }),
        ],
        changes: [
          change('quoted', 'todo', 'done', 2, 12 * DAY),
          change('dollars', 'todo', 'done', 2, 12 * DAY),
          change('estimated', 'todo', 'done', 3, 12 * DAY),
          change('unpriced', 'todo', 'done', 1, 12 * DAY),
        ],
        usage: [
          usage({ printerId: 'x1c', amount: 120, unitPrice: 0.05 }),
          usage({ consumableId: 'pla', unit: 'g', amount: 100, unitPrice: 0.02 }),
          // Not material or printer time, not printing, another currency, and undone.
          usage({ consumableId: 'nozzle', printerId: 'x1c', amount: 120, unitPrice: 1 }),
          usage({ stage: 'finishing', consumableId: 'ipa', unit: 'ml', amount: 50, unitPrice: 1 }),
          usage({ consumableId: 'pla', unit: 'g', amount: 100, unitPrice: 1, currency: 'USD' }),
          usage({ consumableId: 'pla', unit: 'g', amount: 100, unitPrice: 1, undoneAt: 13 * DAY }),
        ],
      }),
      first,
    )

    expect(report.value).toEqual({
      finished: 42,
      quoted: 30,
      estimated: 12,
      unpricedCopies: 1,
      otherCurrencies: [{ currency: 'USD', total: 50 }],
      cost: 8,
      otherCostCurrencies: [{ currency: 'USD', total: 100 }],
      difference: 34,
    })
  })

  it('splits a request finished across two periods by the copies finished in each', () => {
    const split = input({
      requests: [request('a', 5 * DAY, { done: 3 }, { value: { amount: 10, currency: 'EUR', basis: 'quoted' } })],
      changes: [change('a', 'todo', 'done', 1, 12 * DAY), change('a', 'todo', 'done', 2, 22 * DAY)],
    })

    expect(productionReport(split, first).value.finished).toBe(10)
    expect(productionReport(split, second).value.finished).toBe(20)
  })

  it('has no worth for finished copies none of which is priced, and no cost while usage was not recorded', () => {
    const report = productionReport(
      input({ requests: [request('a', 11 * DAY, { done: 1 })], changes: [change('a', 'todo', 'done', 1, 12 * DAY)], usageTracked: false }),
      first,
    )

    expect(report.value).toEqual({
      quoted: 0,
      estimated: 0,
      unpricedCopies: 1,
      otherCurrencies: [],
      otherCostCurrencies: [],
    })
    expect(productionReport(input(), first).value).toMatchObject({ finished: 0, cost: 0, difference: 0 })
  })
})

describe('report periods', () => {
  it('runs the last seven days to the end of today', () => {
    const now = new Date(2026, 11, 19, 15, 30).getTime()

    expect(reportPeriod('7-days', now)).toEqual({ from: new Date(2026, 11, 13).getTime(), to: new Date(2026, 11, 20).getTime() })
  })

  it('reads at most the last 400 days of a longer custom period, and the last 30 days for one before 1970', () => {
    const now = new Date(2026, 11, 19, 15, 30).getTime()
    const to = new Date(2026, 11, 20).getTime()

    expect(reportPeriod('custom', now, { from: '2020-01-01', to: '2026-12-19' })).toEqual({ from: new Date(2025, 10, 15).getTime(), to })
    expect(reportPeriod('custom', now, { from: '0202-01-01', to: '0202-01-05' })).toEqual(reportPeriod('30-days', now))
  })

  it('compares a period with the one of the same length before it', () => {
    expect(previousPeriod(second)).toEqual(first)
  })
})

describe('spread', () => {
  it('takes the nearest-rank median and 90th percentile', () => {
    expect(spread([5, 1, 4, 2, 3, 6, 7, 8, 9, 10])).toEqual({ median: 5, p90: 9, count: 10 })
    expect(spread([])).toBeUndefined()
  })
})
