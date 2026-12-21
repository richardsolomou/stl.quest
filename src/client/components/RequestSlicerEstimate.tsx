import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { formatEstimateMaterial, formatEstimateTime } from '../../core/printEstimates'
import { workerConnected } from '../../core/slicerEstimates'
import { useI18n } from '../i18n'
import { quotingPresetsQuery, requestSlicerEstimateQuery, slicerEstimateReportQuery, slicerWorkerTokensQuery } from '../queries'
import { useNow } from '../useNow'
import { useWorkspaceSlug } from '../workspace'
import { DetailRow } from './DetailRow'
import { formatNumber } from './priceCalculator/format'

/**
 * Admin-only, beside the geometry estimate: what the slicer worker estimated for the request's model with its quoting
 * preset, and how close that preset lands on recorded plates. Nothing shows when no preset estimates the request.
 */
export function RequestSlicerEstimate({ requestId }: { requestId: string }) {
  const { t, locale } = useI18n()
  const copy = t.requests.slicerEstimate
  const workspaceSlug = useWorkspaceSlug()
  const estimateQuery = useQuery(requestSlicerEstimateQuery(workspaceSlug, requestId))
  const estimate = estimateQuery.data
  const presets = useQuery(quotingPresetsQuery(workspaceSlug)).data?.quotingPresets
  const reportQuery = useQuery(slicerEstimateReportQuery(workspaceSlug))
  const report = reportQuery.data?.presets
  const tokens = useQuery(slicerWorkerTokensQuery(workspaceSlug)).data?.tokens
  const now = useNow()
  if (estimateQuery.isError)
    return (
      <DetailRow label={copy.label}>
        <section aria-label={copy.label} data-testid="request-slicer-estimate" className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{copy.loadError}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void estimateQuery.refetch()}>
            {t.shell.query.retry}
          </Button>
        </section>
      </DetailRow>
    )
  if (!estimate) return null
  const preset = presets?.find(({ id }) => id === estimate.presetId)
  const accuracy = report?.find(({ presetId }) => presetId === estimate.presetId)?.accuracy.slicer
  // Until the tokens load, whether a worker is connected is unknown, so the row claims nothing.
  const workerOnline =
    now === undefined ||
    tokens === undefined ||
    tokens.some(({ scope, lastUsedAt }) => scope === 'estimate' && workerConnected(lastUsedAt, now))
  const settingsLink = (
    <Link
      to="/settings/$section"
      params={{ section: 'slicer-estimates' }}
      className="font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:decoration-foreground"
    >
      {copy.setUp}
    </Link>
  )
  return (
    <DetailRow label={copy.label}>
      <section aria-label={copy.label} data-testid="request-slicer-estimate">
        {estimate.status === 'done' ? (
          <span>
            <strong className="font-semibold">
              {`${formatEstimateMaterial(estimate.grams, locale)} g · ${formatEstimateTime(estimate.seconds / 60, t.requests)}`}
            </strong>{' '}
            <span className="text-muted-foreground">{copy.perCopy}</span>
          </span>
        ) : estimate.status === 'slicing' ? (
          <span className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" /> {copy.slicing}
          </span>
        ) : estimate.status === 'failed' ? (
          <span className="text-muted-foreground">{copy.failed(t.settings.slicerEstimates.failures[estimate.failureCode])}</span>
        ) : (
          <span className="text-muted-foreground">{copy.waiting}</span>
        )}
        {preset && (
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {[copy.preset(preset.name), estimate.status === 'done' && estimate.engineVersion].filter(Boolean).join(' · ')}
          </span>
        )}
        {estimate.status === 'done' && (
          <span className="block text-xs text-muted-foreground">
            {reportQuery.isError && !report
              ? copy.accuracyError
              : accuracy?.minutes && accuracy.material
                ? copy.accuracy(
                    accuracy.prints,
                    formatNumber(accuracy.minutes.median * 100, locale, 0),
                    formatNumber(accuracy.material.median * 100, locale, 0),
                  )
                : copy.notMeasured}
          </span>
        )}
        {estimate.status === 'waiting' && !workerOnline && (
          <span className="block text-xs text-muted-foreground">
            {copy.noWorker} {settingsLink}
          </span>
        )}
      </section>
    </DetailRow>
  )
}
