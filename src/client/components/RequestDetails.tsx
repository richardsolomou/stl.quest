import type { PublicPrintRequest } from '../../core/types'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { requesterColor, requesterLabel } from '../requester'
import { DetailRow } from './DetailRow'
import { PrintTypeBadge } from './PrintType'
import { PrintEstimateDetails } from './PrintEstimate'
import { RequestCostEstimate } from './RequestCostEstimate'
import { RequestSlicerEstimate } from './RequestSlicerEstimate'
import { RequestMaterialDetail } from './RequestMaterial'
import { RequestActualCost } from './RequestActualCost'
import { RequestCharge } from './RequestCharge'
import { RequestPlates } from './plates/RequestPlates'
import { ExternalLink } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { requestStoreOrderQuery } from '../queries'
import { STORE_PROVIDER_NAMES } from '../../core/storeOrders'
import { useI18n } from '../i18n'
import { statusText } from '../../core/i18n'
import { workflow } from '../../core/workflow'
import { CopyCells } from './CopyCells'
import { StatusDot } from './StatusDot'
import { AgeStamp } from './AgeStamp'
import { useUsageTracking, useWorkspaceSlug } from '../workspace'
import { RequestTrackingLink } from './RequestTrackingLink'
import { formatMoney } from './priceCalculator/format'
import { RequestContact } from './RequestContact'

export function RequestDetails({
  request,
  people,
  hideRequester,
  showCost,
  isAdmin,
}: {
  request: PublicPrintRequest
  people: { id: string; name: string; color?: string }[]
  hideRequester: boolean
  showCost: boolean
  isAdmin: boolean
}) {
  const { t, locale } = useI18n()
  const usageTracking = useUsageTracking()
  const stages = workflow.statuses.filter(({ id }) => (request.counts[id] ?? 0) > 0)
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="font-heading text-xl/none font-bold uppercase">{t.requests.details.copyCount(request.quantity)}</span>
          {stages.map(({ id }) => (
            <span key={id} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <StatusDot status={id} />
              <span className="font-mono text-foreground">{request.counts[id]}</span>
              {statusText(t, 'label', id)}
            </span>
          ))}
        </div>
        <CopyCells counts={request.counts} />
      </section>
      {request.notes && (
        <section className="border-l-3 border-note py-0.5 pl-3">
          <h3 className="font-heading text-xs font-bold tracking-[0.015em] text-note uppercase">{t.requests.fields.notes}</h3>
          <p className="mt-0.5 font-medium whitespace-pre-wrap break-words leading-relaxed text-note">{request.notes}</p>
        </section>
      )}
      <dl>
        <DetailRow label={t.requests.fields.printer}>
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {request.printType && <PrintTypeBadge printType={request.printType} />}
            <span className="min-w-0 break-words">
              {request.printer?.name ?? (request.printType ? t.requests.details.anyCompatiblePrinter : t.requests.details.decideLater)}
            </span>
          </span>
        </DetailRow>
        {showCost && <RequestMaterialDetail request={request} />}
        {!hideRequester && (
          <DetailRow label={t.requests.fields.requester}>
            <span className="flex flex-wrap items-center gap-2">
              <Badge className="ph-no-capture rounded-[4px] text-white" style={{ backgroundColor: requesterColor(request, people) }}>
                {requesterLabel(request, t.requests.requesterFallback)}
              </Badge>
              <AgeStamp since={request.createdAt} label={t.requests.details.submittedAgo} className="text-xs" />
            </span>
            {request.contact && (
              <RequestContact
                requestId={request.id}
                contact={request.contact}
                unsubscribed={request.contactUnsubscribedAt !== undefined}
                canEdit={isAdmin}
              />
            )}
            {request.intake === 'public_form' && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t.requests.details.fromForm}
                {request.contactConfirmed !== undefined &&
                  ` · ${request.contactConfirmed ? t.requests.details.emailConfirmed : t.requests.details.emailUnconfirmed}`}
              </p>
            )}
          </DetailRow>
        )}
        {request.trackingToken && (
          <DetailRow label={t.tracking.link.label}>
            <RequestTrackingLink requestId={request.id} token={request.trackingToken} canRotate={isAdmin} />
          </DetailRow>
        )}
        {request.quote && (
          <DetailRow label={t.requests.details.formQuote}>
            <span className="tabular-nums" data-testid="request-form-quote">
              {t.requests.details.formQuoteValue(
                formatMoney(request.quote.total, request.quote.currency, locale),
                request.quote.quantity,
                formatMoney(request.quote.perCopy, request.quote.currency, locale),
              )}
            </span>
            {request.quote.minimumApplied && <p className="mt-0.5 text-xs text-muted-foreground">{t.requests.details.formQuoteMinimum}</p>}
          </DetailRow>
        )}
        <PrintEstimateDetails request={request} />
        {showCost && <RequestSlicerEstimate requestId={request.id} />}
        {showCost && (
          <>
            <RequestCostEstimate request={request} />
            {usageTracking && (
              <>
                <RequestActualCost requestId={request.id} people={people} />
                <RequestPlates requestId={request.id} />
                <RequestCharge request={request} />
              </>
            )}
          </>
        )}
        {request.sourceUrl && <RequestSource request={request} sourceUrl={request.sourceUrl} />}
      </dl>
    </div>
  )
}

/** A store order's request names its order, and says it waits for the product's model rather than being link only. */
function RequestSource({ request, sourceUrl }: { request: PublicPrintRequest; sourceUrl: string }) {
  const { t } = useI18n()
  const workspaceSlug = useWorkspaceSlug()
  const { data: order, isPending } = useQuery(requestStoreOrderQuery(workspaceSlug, request.id))
  return (
    <DetailRow label={t.requests.fields.source}>
      <a
        className={cn(
          'inline-flex max-w-full items-center gap-1.5 font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:decoration-foreground',
          // A link breaks anywhere, as a long address must; an order's name breaks between words.
          order ? 'break-words' : 'break-all',
        )}
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t.requests.details.openSourceLink}
      >
        {order ? t.requests.details.storeOrder(STORE_PROVIDER_NAMES[order.provider], order.orderNumber) : sourceLabel(sourceUrl)}
        <ExternalLink className="size-3.5 shrink-0" />
      </a>
      {/* Until the order is known, neither hint shows, so a store request never flashes as link only. */}
      {!request.hasFile && !isPending && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {order ? t.requests.details.waitingForStoreModel : t.requests.details.linkOnly}
        </p>
      )}
    </DetailRow>
  )
}

function sourceLabel(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
