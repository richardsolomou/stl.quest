import type { Consumable } from './consumables'
import type { EquipmentItem } from './equipment'
import { priceRequest, type PriceCalculatorCurrency, type PriceCalculatorSettings } from './priceCalculator'
import { automaticEstimateFields, requestPrintEstimate } from './printEstimates'
import type { PrinterRunCount } from './printJobs'
import type { PrinterProfile, PrintRequest } from './types'
import { inCurrency, isSpend, spendCategory, spendPeriod, type CurrencyTotal, type SpendPeriod } from './spend'
import { usageCost, type UsageEvent } from './usage'
import { initialStatus, isReadyStatus, workflow, type StatusId } from './workflow'

/**
 * The production report: what a workspace received, finished, and was worth over a period, how long its prints waited,
 * and how its printers ran, read from the copy stage log, the requests, and the usage log.
 *
 * The contract every figure keeps:
 * - A copy counts as finished once per period, at its first entry into Ready in it, however often it goes back and returns.
 * - A request whose copies finish across periods adds to each period's value for the copies finished in it.
 * - Utilisation is the hours a printer printed over the hours in the period, for each printer with a run in it.
 * - Copies a print finished stay counted after the print is deleted, without a worth.
 * - A figure with nothing to read it from is absent, never zero: copies before the log began, printer time and cost
 *   while usage was not recorded, and the worth of copies that have neither a charge nor an estimate.
 * - Money follows spend's currency policy: recorded amounts stay as recorded and other currencies are totalled on their
 *   own, never converted.
 */

/** Copies of a print moved from one stage to another, added to one when there is no `from`, or deleted from one when there is no `to`. */
export type CopyStageChange = { requestId: string; from?: StatusId; to?: StatusId; copies: number; at: number }

/** Where a request came in. */
export const REQUEST_SOURCES = ['board'] as const
export type RequestSource = (typeof REQUEST_SOURCES)[number]

/** What one finished copy is worth: its charge in the currency it was recorded in, or the calculator's suggested price. */
export type CopyValue = { amount: number; currency: PriceCalculatorCurrency; basis: 'quoted' | 'estimated' }

export type ReportRequest = {
  id: string
  createdAt: number
  source: RequestSource
  /** Copies in each stage now. */
  counts: Record<StatusId, number>
  value?: CopyValue
}

/** How the workspace prices finished work it has no charge for; absent while its calculator was never set up. */
export type ValuePricing = {
  rates: PriceCalculatorSettings
  printers: PrinterProfile[]
  /** The library priced as usage prices it. */
  consumables: Consumable[]
  equipment: EquipmentItem[]
  printerRuns: PrinterRunCount[]
}

/**
 * What one copy of a request is worth: its charge spread over its copies, in the currency it was recorded in, else the
 * calculator's suggested price for its estimate on its printer, spread the same way. Undefined when neither can be had.
 */
export function copyValue(request: PrintRequest, currency: PriceCalculatorCurrency, pricing?: ValuePricing): CopyValue | undefined {
  if (request.quantity < 1) return undefined
  if (request.charged) return { amount: request.charged.amount / request.quantity, currency: request.charged.currency, basis: 'quoted' }
  if (!pricing) return undefined
  const printer = pricing.printers.find((profile) => profile.id === request.printerId)
  const printType = printer?.printType ?? request.requestedPrintType
  const estimate = requestPrintEstimate({ ...request, printType, ...automaticEstimateFields(request, printType, pricing.rates) })
  if (!printType || !estimate) return undefined
  const quote = priceRequest(
    { rates: pricing.rates, consumables: pricing.consumables, printer, equipment: pricing.equipment, printerRuns: pricing.printerRuns },
    { ...estimate, printType, quantity: request.quantity },
  )
  return quote ? { amount: quote.result.suggestedPrice / request.quantity, currency, basis: 'estimated' } : undefined
}

export type ReportPrinter = { id: string; name: string; archived: boolean }

export type ReportInput = {
  requests: ReportRequest[]
  /** Every logged change of each request, in the order they happened. */
  changes: CopyStageChange[]
  /** Usage recorded in the period, undone events included or not. */
  usage: UsageEvent[]
  printers: ReportPrinter[]
  /** The consumable library, which says whether a consumable used is material. */
  consumables: Consumable[]
  currency: PriceCalculatorCurrency
  /** When the workspace's first copy stage change was logged; absent while none has been. */
  logStartedAt?: number
  /** Whether usage tracking is on; with it off, a period with no usage recorded has no printer time or cost to show. */
  usageTracked: boolean
}

/** The middle and the 90th percentile of some durations in milliseconds, and how many there were. */
export type Spread = { median: number; p90: number; count: number }

export type PrinterFigures = {
  id: string
  name: string
  /** Hours, runs, and failed runs are absent when no usage was recorded to read them from. */
  hours?: number
  runs?: number
  failedRuns?: number
  /** Failed runs over runs; absent with no runs. */
  failureRate?: number
  /** Hours printed over the hours in the period; absent with no runs. */
  utilisation?: number
}

export type ProductionReport = {
  period: SpendPeriod
  /** Copies are absent for a period that ended before the log began. */
  throughput: { requests: number; copies?: number; copiesPerDay?: number }
  sources: { source: RequestSource; requests: number }[]
  leadTime: {
    /** From the request to its first copy reaching Ready, for requests whose first copy did so in the period. */
    firstReady?: Spread
    /** From the request to its last copy reaching Ready, for requests whose last copy did so in the period. */
    allReady?: Spread
    /** How long copies stayed in each stage before Ready, for stays that ended in the period. */
    stages: { status: StatusId; spread?: Spread }[]
  }
  /** Each printer with runs in the period or still in use, most hours first. */
  printers: PrinterFigures[]
  value: {
    /**
     * What the finished copies were worth in the workspace currency; absent when copies are, or when copies finished
     * but none has a charge or estimate in it.
     */
    finished?: number
    quoted: number
    estimated: number
    /** Finished copies with no charge or estimate, which add nothing. */
    unpricedCopies: number
    /** Finished work charged in other currencies, each on its own. */
    otherCurrencies: CurrencyTotal[]
    /** Material and printer time spent printing in the period, in the workspace currency; absent with no usage recorded. */
    cost?: number
    /** Printing spend recorded in other currencies, each on its own. */
    otherCostCurrencies: CurrencyTotal[]
    /** Finished work less printing cost, when both are known: a comparison, not an account of profit. */
    difference?: number
  }
}

export const REPORT_PERIODS = ['7-days', '30-days', '3-months', 'custom'] as const
export type ReportPeriodPreset = (typeof REPORT_PERIODS)[number]

const DAY = 86_400_000
const HOUR = 3_600_000

/** Every preset runs to the end of today; a custom range covers both of its days, in either order. */
export function reportPeriod(preset: ReportPeriodPreset, now: number, custom?: { from?: string; to?: string }): SpendPeriod {
  if (preset !== '7-days') return spendPeriod(preset, now, custom)
  const today = new Date(now)
  return { from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6).getTime(), to: spendPeriod('30-days', now).to }
}

/** The period of the same length just before. */
export function previousPeriod(period: SpendPeriod): SpendPeriod {
  return { from: period.from - (period.to - period.from), to: period.from }
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const values = map.get(key)
  if (values) values.push(value)
  else map.set(key, [value])
}

function within(time: number, period: SpendPeriod) {
  return time >= period.from && time < period.to
}

/** The nearest-rank percentile of sorted values. */
function percentile(sorted: number[], fraction: number) {
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)]
}

export function spread(durations: number[]): Spread | undefined {
  if (durations.length === 0) return undefined
  const sorted = [...durations].sort((a, b) => a - b)
  return { median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), count: sorted.length }
}

type Stay = { status: StatusId; enteredAt: number; leftAt: number }
type Timeline = { firstReadyAt?: number; allReadyAt?: number; stays: Stay[] }

/**
 * A request's copies followed through its log, first in, first out within each stage, from every copy waiting in the
 * first stage when it was made. Undefined when the log cannot explain where its copies are now, as for a request moved
 * before the log was kept.
 */
export function copyTimeline(request: Pick<ReportRequest, 'createdAt' | 'counts'>, changes: CopyStageChange[]): Timeline | undefined {
  const first = initialStatus().id
  const net = new Map<StatusId, number>()
  for (const { from, to, copies } of changes) {
    if (from) net.set(from, (net.get(from) ?? 0) - copies)
    if (to) net.set(to, (net.get(to) ?? 0) + copies)
  }
  const stages = new Set([...Object.keys(request.counts), ...net.keys()])
  for (const status of stages) {
    const before = (request.counts[status] ?? 0) - (net.get(status) ?? 0)
    if (status === first ? before < 0 : before !== 0) return undefined
  }
  const waiting = (request.counts[first] ?? 0) - (net.get(first) ?? 0)
  const copies = new Map<StatusId, number[]>([[first, Array.from({ length: waiting }, () => request.createdAt)]])
  const held = (status: StatusId) => {
    const list = copies.get(status) ?? []
    copies.set(status, list)
    return list
  }
  const timeline: Timeline = { stays: [] }
  let total = waiting
  let ready = false
  // Changes logged at the same moment may come in any order, so each waits until its stage holds the copies it takes.
  for (let start = 0; start < changes.length;) {
    const at = changes[start].at
    let end = start
    while (end < changes.length && changes[end].at === at) end++
    let moment = changes.slice(start, end)
    start = end
    while (moment.length > 0) {
      const next = moment.find((change) => !change.from || held(change.from).length >= change.copies)
      if (!next) return undefined
      moment = moment.filter((change) => change !== next)
      if (!next.from) {
        if (next.to) held(next.to).push(...Array.from({ length: next.copies }, () => at))
        total += next.copies
        continue
      }
      const taken = held(next.from).splice(0, next.copies)
      if (!next.to) {
        total -= next.copies
        continue
      }
      for (const enteredAt of taken) timeline.stays.push({ status: next.from, enteredAt, leftAt: at })
      held(next.to).push(...taken.map(() => at))
      if (isReadyStatus(next.to)) timeline.firstReadyAt ??= at
    }
    const allReady = total > 0 && workflow.statuses.every((status) => isReadyStatus(status.id) || held(status.id).length === 0)
    if (allReady && !ready) timeline.allReadyAt = at
    ready = allReady
  }
  return timeline
}

/**
 * Copies that reached Ready in the period, each counted once at its first entry in it. The log holds counts, not copies,
 * so copies sent back from Ready are taken to be ones already counted in the period while there are any, and as many of
 * those as come back to Ready are not counted again.
 */
function finishedCopies(changes: CopyStageChange[], period: SpendPeriod) {
  let finished = 0
  let counted = 0
  let sentBack = 0
  for (const { from, to, copies, at } of changes) {
    if (!within(at, period)) continue
    const fromReady = from !== undefined && isReadyStatus(from)
    const toReady = to !== undefined && isReadyStatus(to)
    if (toReady && !fromReady) {
      const again = Math.min(copies, sentBack)
      sentBack -= again
      finished += copies - again
      counted += copies
    } else if (fromReady && !toReady) {
      const taken = Math.min(copies, counted)
      counted -= taken
      if (to) sentBack += taken
    }
  }
  return finished
}

/** Printer time on a printer in the library, not the wear of its parts. */
function printerRun(event: UsageEvent): event is UsageEvent & { printerId: string } {
  return (
    isSpend(event) &&
    event.stage === 'printing' &&
    event.kind === 'use' &&
    event.unit === 'minute' &&
    !event.consumableId &&
    !event.deletedItemKind &&
    event.printerId !== undefined
  )
}

/**
 * Each printer's runs as the maintenance figures count them: a plate counts once for all its prints, and each copy
 * printed without one is a plate of its own. A run failed when everything it recorded failed.
 */
function printerFigures(input: ReportInput, period: SpendPeriod, usageRecorded: boolean): PrinterFigures[] {
  const listed = (printer: ReportPrinter) => ({ id: printer.id, name: printer.name })
  if (!usageRecorded) return input.printers.filter((printer) => !printer.archived).map(listed)
  const hours = (period.to - period.from) / HOUR
  const figures = new Map<string, { minutes: number; runs: number; failedRuns: number }>()
  const plates = new Map<string, { printerId: string; failed: boolean }>()
  for (const event of input.usage) {
    if (!printerRun(event) || !within(event.createdAt, period)) continue
    const entry = figures.get(event.printerId) ?? { minutes: 0, runs: 0, failedRuns: 0 }
    entry.minutes += event.amount
    figures.set(event.printerId, entry)
    const failed = event.outcome === 'failed'
    if (event.plateId) {
      const plate = plates.get(event.plateId) ?? { printerId: event.printerId, failed: true }
      plate.failed &&= failed
      plates.set(event.plateId, plate)
      continue
    }
    entry.runs += event.copies ?? 1
    if (failed) entry.failedRuns += event.copies ?? 1
  }
  for (const { printerId, failed } of plates.values()) {
    const entry = figures.get(printerId)!
    entry.runs++
    if (failed) entry.failedRuns++
  }
  return input.printers
    .filter((printer) => !printer.archived || figures.has(printer.id))
    .map((printer) => {
      const { minutes, runs, failedRuns } = figures.get(printer.id) ?? { minutes: 0, runs: 0, failedRuns: 0 }
      return {
        ...listed(printer),
        hours: minutes / 60,
        runs,
        failedRuns,
        ...(runs > 0 && { failureRate: failedRuns / runs, utilisation: minutes / 60 / hours }),
      }
    })
    .sort((a, b) => b.hours - a.hours || b.runs - a.runs || a.name.localeCompare(b.name))
}

/** Material and printer time used printing in the period: in the workspace currency, and in each other on its own. */
function printingCost(input: ReportInput, period: SpendPeriod) {
  const consumables = new Map(input.consumables.map((consumable) => [consumable.id, consumable]))
  let cost = 0
  const others = new Map<PriceCalculatorCurrency, number>()
  for (const event of input.usage) {
    if (!isSpend(event) || event.stage !== 'printing' || !within(event.createdAt, period)) continue
    const category = spendCategory(event, consumables)
    if (category !== 'material' && category !== 'printer') continue
    if (inCurrency(event, input.currency)) cost += usageCost(event)
    else others.set(event.currency!, (others.get(event.currency!) ?? 0) + usageCost(event))
  }
  return { cost, others: currencyTotals(others) }
}

function currencyTotals(totals: Map<PriceCalculatorCurrency, number>): CurrencyTotal[] {
  return [...totals].map(([currency, total]) => ({ currency, total })).sort((a, b) => b.total - a.total)
}

export function productionReport(input: ReportInput, period: SpendPeriod): ProductionReport {
  const changesByRequest = new Map<string, CopyStageChange[]>()
  for (const change of input.changes) append(changesByRequest, change.requestId, change)
  const received = input.requests.filter((request) => within(request.createdAt, period))
  const logged = input.logStartedAt !== undefined && input.logStartedAt < period.to
  const usageRecorded = input.usageTracked || input.usage.some((event) => within(event.createdAt, period))
  const firstReady: number[] = []
  const allReady: number[] = []
  const stays = new Map<StatusId, number[]>()
  const value = { quoted: 0, estimated: 0, unpricedCopies: 0 }
  const otherCurrencies = new Map<PriceCalculatorCurrency, number>()
  let copies = 0
  let pricedCopies = 0
  for (const request of input.requests) {
    const changes = changesByRequest.get(request.id) ?? []
    const finished = finishedCopies(changes, period)
    copies += finished
    if (!request.value) value.unpricedCopies += finished
    else if (request.value.currency !== input.currency) {
      if (finished)
        otherCurrencies.set(request.value.currency, (otherCurrencies.get(request.value.currency) ?? 0) + finished * request.value.amount)
    } else {
      value[request.value.basis] += finished * request.value.amount
      pricedCopies += finished
    }
    const timeline = copyTimeline(request, changes)
    if (!timeline) continue
    if (timeline.firstReadyAt !== undefined && within(timeline.firstReadyAt, period))
      firstReady.push(timeline.firstReadyAt - request.createdAt)
    if (timeline.allReadyAt !== undefined && within(timeline.allReadyAt, period)) allReady.push(timeline.allReadyAt - request.createdAt)
    for (const stay of timeline.stays) {
      if (within(stay.leftAt, period)) append(stays, stay.status, stay.leftAt - stay.enteredAt)
    }
  }
  // A deleted print keeps its log, so the copies it finished still count, with no worth left to read.
  const listed = new Set(input.requests.map((request) => request.id))
  for (const [requestId, changes] of changesByRequest) {
    if (listed.has(requestId)) continue
    const finished = finishedCopies(changes, period)
    copies += finished
    value.unpricedCopies += finished
  }
  const finished = logged && (copies === 0 || pricedCopies > 0) ? value.quoted + value.estimated : undefined
  const spent = printingCost(input, period)
  const cost = usageRecorded ? spent.cost : undefined
  const days = Math.max(1, Math.round((period.to - period.from) / DAY))
  return {
    period,
    throughput: { requests: received.length, ...(logged && { copies, copiesPerDay: copies / days }) },
    sources: REQUEST_SOURCES.map((source) => ({ source, requests: received.filter((request) => request.source === source).length })),
    leadTime: {
      firstReady: spread(firstReady),
      allReady: spread(allReady),
      stages: workflow.statuses
        .filter((status) => !isReadyStatus(status.id))
        .map((status) => ({ status: status.id, spread: spread(stays.get(status.id) ?? []) })),
    },
    printers: printerFigures(input, period, usageRecorded),
    value: {
      finished,
      ...value,
      otherCurrencies: currencyTotals(otherCurrencies),
      cost,
      otherCostCurrencies: spent.others,
      difference: finished !== undefined && cost !== undefined ? finished - cost : undefined,
    },
  }
}
