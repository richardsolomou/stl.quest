import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { Button } from '@/components/ui/button'
import type { Consumable } from '../../../core/consumables'
import { errorMessage } from '../../../core/error'
import { formatDate } from '../../../core/format'
import { ORDER_VENDOR_BRANDS } from '../../../core/orders/orderRestock'
import type { PendingOrder } from '../../../core/orders/pendingOrders'
import { discardPendingOrder } from '../../../server/fns'
import { useI18n } from '../../i18n'
import { pendingOrdersQuery } from '../../queries'
import { invalidateQueries } from '../../queryState'
import { ConfirmDialog } from '../ConfirmDialog'
import { OrderRestockDialog } from './OrderRestockDialog'

/**
 * Orders that arrived by email and wait for someone to confirm them. Reviewing one opens the restock dialog already
 * read; discarding one drops it without restocking. Nothing shows while none wait.
 */
export function PendingOrders({ workspaceSlug, consumables }: { workspaceSlug: string; consumables: Consumable[] }) {
  const { t, locale } = useI18n()
  const copy = t.settings.consumables.order
  const queryClient = useQueryClient()
  const orders = useQuery(pendingOrdersQuery(workspaceSlug)).data?.orders ?? []
  const [reviewing, setReviewing] = useState<PendingOrder>()
  const [discarding, setDiscarding] = useState<PendingOrder>()
  const callDiscard = useServerFn(discardPendingOrder)
  const discard = useMutation({
    mutationFn: (id: string) => callDiscard({ data: { workspaceSlug, id } }),
    onSuccess: async () => {
      await invalidateQueries(queryClient, 'pending-orders')
      setDiscarding(undefined)
    },
  })
  if (!orders.length && !reviewing) return null
  const shop = (order: PendingOrder) => ORDER_VENDOR_BRANDS[order.vendor]
  return (
    <div className="grid min-w-0 gap-1">
      <h3 className="text-sm font-semibold">
        {copy.pending} <span className="font-mono text-xs font-normal text-muted-foreground">{orders.length}</span>
      </h3>
      <ul className="grid min-w-0 divide-y">
        {orders.map((order) => {
          const date = formatDate(order.receivedAt, locale)
          return (
            <li key={order.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{copy.pendingName(shop(order))}</p>
                <p className="text-xs text-muted-foreground">{copy.pendingDetail(date, order.lines.length)}</p>
              </div>
              <span className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={copy.discardLabel(shop(order), date)}
                  onClick={() => {
                    discard.reset()
                    setDiscarding(order)
                  }}
                >
                  {copy.discard}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={copy.reviewLabel(shop(order), date)}
                  onClick={() => setReviewing(order)}
                >
                  {copy.review}
                </Button>
              </span>
            </li>
          )
        })}
      </ul>
      {reviewing && (
        <OrderRestockDialog
          workspaceSlug={workspaceSlug}
          consumables={consumables}
          pending={reviewing}
          onClose={() => setReviewing(undefined)}
        />
      )}
      <ConfirmDialog
        open={Boolean(discarding)}
        title={copy.discardTitle}
        description={copy.discardDescription}
        confirmLabel={copy.discard}
        destructive
        pending={discard.isPending}
        problem={
          discard.error
            ? { title: copy.discardFailed, hint: copy.discardDescription, error: errorMessage(discard.error, copy.discardFailed) }
            : undefined
        }
        onConfirm={() => discarding && discard.mutate(discarding.id)}
        onCancel={() => setDiscarding(undefined)}
      />
    </div>
  )
}
