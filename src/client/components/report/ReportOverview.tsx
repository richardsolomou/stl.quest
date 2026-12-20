import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePostHog } from '@posthog/react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { cn } from '@/lib/utils'
import { MAX_REPORT_DAYS, REPORT_PERIODS, reportPeriod, type ProductionReport, type ReportPeriodPreset } from '../../../core/report'
import { dayString } from '../../../core/spend'
import { useI18n } from '../../i18n'
import { productionReportQuery } from '../../queries'
import { reportViewedProperties } from '../../telemetry'
import { useUsageTracking } from '../../workspace'
import { formatMoney, formatNumber } from '../priceCalculator/format'
import { QueryState } from '../QueryState'
import { Docket, PageHeader, SettingsPage } from '../settings/SettingsLayout'
import { reportTables, tableCsv, tableFileName, type ReportTable } from './tables'

export type ReportSearch = { period?: ReportPeriodPreset; from?: string; to?: string }

const TABLE_LIMIT = 8

export function ReportOverview({
  workspaceSlug,
  search,
  onSearchChange,
}: {
  workspaceSlug: string
  search: ReportSearch
  onSearchChange: (search: ReportSearch) => void
}) {
  const { t, locale } = useI18n()
  const copy = t.report
  const posthog = usePostHog()
  const tracking = useUsageTracking()
  const now = useMemo(() => Date.now(), [])
  const preset = search.period ?? '30-days'
  const period = reportPeriod(preset, now, search)
  const report = useQuery(productionReportQuery(workspaceSlug, period))
  useEffect(() => {
    posthog.capture('report_viewed', reportViewedProperties(preset))
  }, [posthog, preset])
  const choosePreset = (next: ReportPeriodPreset) =>
    onSearchChange(next === 'custom' ? { period: next, from: dayString(period.from), to: dayString(period.to - 1) } : { period: next })
  const header = (
    <>
      <PageHeader title={copy.title} description={copy.description} />
      <div className="-mt-3 flex flex-wrap items-end gap-3">
        <SegmentedControl
          legend={copy.period.legend}
          value={preset}
          options={REPORT_PERIODS.map((value) => ({ value, label: copy.period[value] }))}
          onChange={choosePreset}
          className="grid w-full grid-cols-2 sm:flex sm:w-auto [&>button]:px-3"
        />
        {preset === 'custom' && (
          <div className="flex flex-wrap items-end gap-3">
            {(['from', 'to'] as const).map((edge) => (
              <label key={edge} className="flex flex-col gap-1 text-xs font-medium">
                {copy.period[edge]}
                <Input
                  type="date"
                  className="w-40"
                  value={dayString(edge === 'from' ? period.from : period.to - 1)}
                  onChange={(event) => event.target.value && onSearchChange({ ...search, period: 'custom', [edge]: event.target.value })}
                />
              </label>
            ))}
            <p className="pb-2 text-xs text-muted-foreground">{copy.period.limit(MAX_REPORT_DAYS)}</p>
          </div>
        )}
      </div>
    </>
  )

  if (!report.data) {
    return (
      <SettingsPage>
        {header}
        <QueryState
          loading={!report.error}
          error={report.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void report.refetch()}
        />
      </SettingsPage>
    )
  }

  const { current, previous, currency } = report.data
  const money = (value: number | undefined) => (value === undefined ? undefined : formatMoney(value, currency, locale))
  const count = (value: number | undefined, digits = 0) => (value === undefined ? undefined : formatNumber(value, locale, digits))
  const tables = reportTables(current, t, locale)
  return (
    <SettingsPage>
      {header}
      <div className={cn('flex min-w-0 flex-col gap-6 transition-opacity', report.isPlaceholderData && 'opacity-60')}>
        <Docket title={copy.throughput.title}>
          <StatGrid>
            <Stat
              label={copy.throughput.requests}
              value={count(current.throughput.requests)}
              before={count(previous.throughput.requests)}
            />
            <Stat label={copy.throughput.copies} value={count(current.throughput.copies)} before={count(previous.throughput.copies)} />
            <Stat
              label={copy.throughput.perDay}
              value={count(current.throughput.copiesPerDay, 1)}
              before={count(previous.throughput.copiesPerDay, 1)}
              className="col-span-2 sm:col-span-1"
            />
          </StatGrid>
        </Docket>
        <Docket title={copy.value.title}>
          <StatGrid>
            <Stat
              label={copy.value.finished}
              value={money(current.value.finished)}
              before={money(previous.value.finished)}
              note={copy.value.finishedNote(money(current.value.quoted)!, money(current.value.estimated)!)}
            />
            <Stat
              label={copy.value.cost}
              value={money(current.value.cost)}
              before={money(previous.value.cost)}
              note={copy.value.costNote}
            />
            <Stat
              label={copy.value.difference}
              value={money(current.value.difference)}
              before={money(previous.value.difference)}
              className="col-span-2 sm:col-span-1"
            />
          </StatGrid>
          {(current.value.unpricedCopies > 0 ||
            current.value.otherCurrencies.length > 0 ||
            current.value.otherCostCurrencies.length > 0) && (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              {current.value.unpricedCopies > 0 && <p>{copy.value.unpriced(current.value.unpricedCopies)}</p>}
              {current.value.otherCurrencies.map((other) => (
                <p key={`charged:${other.currency}`}>
                  {copy.value.otherCurrency(formatMoney(other.total, other.currency, locale), other.currency)}
                </p>
              ))}
              {current.value.otherCostCurrencies.map((other) => (
                <p key={`spent:${other.currency}`}>
                  {t.spend.otherCurrency(formatMoney(other.total, other.currency, locale), other.currency)}
                </p>
              ))}
            </div>
          )}
        </Docket>
        <Docket title={copy.leadTime.title} description={copy.leadTime.description}>
          {hasLeadTime(current) ? (
            <TableSection table={tables['lead-time']} period={current.period} />
          ) : (
            <p className="text-sm text-muted-foreground">{copy.leadTime.empty}</p>
          )}
        </Docket>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Docket title={copy.printers.title} description={copy.printers.description}>
            {!tracking && <p className="text-sm text-muted-foreground">{copy.printers.trackingOff}</p>}
            {current.printers.length ? (
              <TableSection table={tables.printers} period={current.period} />
            ) : (
              <p className="text-sm text-muted-foreground">{copy.printers.empty}</p>
            )}
          </Docket>
          <Docket title={copy.sources.title}>
            <TableSection table={tables.sources} period={current.period} />
          </Docket>
        </div>
      </div>
    </SettingsPage>
  )
}

function hasLeadTime(report: ProductionReport) {
  const { firstReady, allReady, stages } = report.leadTime
  return Boolean(firstReady || allReady || stages.some(({ spread }) => spread))
}

function StatGrid({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-3">{children}</dl>
}

/** A figure with the period before's beside it; an unavailable one shows a dash and says so, never a zero. */
function Stat({
  label,
  value,
  before,
  note,
  className,
}: {
  label: string
  value: string | undefined
  before: string | undefined
  note?: string
  className?: string
}) {
  const { t } = useI18n()
  const copy = t.report
  return (
    <div className={cn('@container flex min-w-0 flex-col gap-2 bg-card px-4 py-4', className)}>
      <dt className="font-heading text-xs font-bold tracking-[0.015em] text-muted-foreground uppercase">{label}</dt>
      <dd
        className={cn(
          'text-[clamp(1rem,13cqw,1.5rem)] leading-none font-semibold tabular-nums [overflow-wrap:anywhere]',
          value === undefined && 'text-muted-foreground',
        )}
      >
        {value ?? copy.none}
      </dd>
      <dd className="text-xs text-muted-foreground tabular-nums">
        {value === undefined ? copy.unavailable : copy.previous(before ?? copy.none)}
      </dd>
      {note && value !== undefined && <dd className="text-xs text-muted-foreground">{note}</dd>}
    </div>
  )
}

/** A table capped to a fixed footprint, with the rest behind a button and the whole table as a CSV download. */
function TableSection({ table, period }: { table: ReportTable; period: { from: number; to: number } }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const hidden = expanded ? 0 : Math.max(0, table.rows.length - TABLE_LIMIT)
  const rows = hidden ? table.rows.slice(0, TABLE_LIMIT) : table.rows
  const download = () => {
    const url = URL.createObjectURL(new Blob(['\uFEFF', tableCsv(table)], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = tableFileName(table, period)
    link.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full text-sm" data-report-table={table.id}>
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              {table.columns.map((column, index) => (
                <th
                  key={column.label}
                  scope="col"
                  className={cn(
                    'py-1.5 font-medium whitespace-nowrap',
                    index === 0 ? 'w-full' : 'pl-3',
                    column.numeric && 'text-right',
                    column.wide && 'max-sm:hidden',
                  )}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-border/60 last:border-0">
                {row.cells.map((cell, index) =>
                  index === 0 ? (
                    <th
                      key={table.columns[index].label}
                      scope="row"
                      className="ph-no-capture py-1.5 text-left font-normal [overflow-wrap:anywhere]"
                    >
                      {cell}
                    </th>
                  ) : (
                    <td
                      key={table.columns[index].label}
                      className={cn(
                        'py-1.5 pl-3 whitespace-nowrap tabular-nums',
                        table.columns[index].numeric && 'text-right font-mono',
                        table.columns[index].wide && 'max-sm:hidden',
                      )}
                    >
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        {hidden > 0 && (
          <Button type="button" variant="outline" size="sm" onClick={() => setExpanded(true)}>
            {t.report.more(hidden)}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={download}>
          <Download />
          {t.report.exportCsv}
        </Button>
      </div>
    </div>
  )
}
