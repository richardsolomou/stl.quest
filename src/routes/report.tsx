import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { AppShell } from '../client/components/AppShell'
import { ReportOverview, type ReportSearch } from '../client/components/report/ReportOverview'
import { sessionQuery } from '../client/queries'
import { REPORT_PERIODS, type ReportPeriodPreset } from '../core/report'
import { localDay } from '../core/spend'

function validateReportSearch(input: Record<string, unknown>): ReportSearch {
  const day = (value: unknown) => (typeof value === 'string' && localDay(value) !== undefined ? value : undefined)
  return {
    period: REPORT_PERIODS.includes(input.period as ReportPeriodPreset) ? (input.period as ReportPeriodPreset) : undefined,
    from: day(input.from),
    to: day(input.to),
  }
}

export const Route = createFileRoute('/report')({ validateSearch: validateReportSearch, component: ReportPage })

function ReportPage() {
  const { data: session } = useSuspenseQuery(sessionQuery())
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const identity = session.identity
  const authorized = Boolean(identity?.role === 'admin' && identity.workspaceSlug)
  useEffect(() => {
    if (!authorized) void navigate({ to: '/' })
  }, [authorized, navigate])
  if (!authorized) return null
  return (
    <AppShell active="report">
      <ReportOverview
        workspaceSlug={identity!.workspaceSlug!}
        search={search}
        onSearchChange={(next) => void navigate({ search: next, replace: true })}
      />
    </AppShell>
  )
}
