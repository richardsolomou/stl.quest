import type { PublicPrintRequest } from '../../core/types'
import { BulkRequestRow } from './BulkRequestRow'
import { ConfirmDialog } from './ConfirmDialog'
import { RequestStoreProducts } from './RequestStoreProducts'
import { useI18n } from '../i18n'

export function BulkDeleteDialog({
  entries,
  pending = false,
  title,
  confirmLabel,
  error,
  wholeRequestIds,
  onConfirm,
  onCancel,
}: {
  /** One row per card; `key` tells apart cards of the same print. */
  entries: { key?: string; request: PublicPrintRequest; count: number }[]
  pending?: boolean
  title?: string
  confirmLabel?: string
  error?: Error | string
  /** Prints the deletion removes whole, for an admin, whose store products it says lose their model. */
  wholeRequestIds?: string[]
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const d = t.board.bulkDelete
  const total = entries.reduce((sum, entry) => sum + entry.count, 0)

  return (
    <ConfirmDialog
      open
      title={title ?? d.title(entries.length)}
      description={d.description(total)}
      confirmLabel={confirmLabel ?? d.confirm(total)}
      destructive
      size="lg"
      pending={pending}
      problem={error ? { title: d.problemTitle, faultHint: d.problemHint, error } : undefined}
      onConfirm={onConfirm}
      onCancel={onCancel}
      details={
        <div className="space-y-3">
          <div className="max-h-[50dvh] space-y-2 overflow-y-auto">
            {entries.map(({ key, request, count }) => (
              <BulkRequestRow key={key ?? request.id} request={request} detail={d.instances(count)} />
            ))}
          </div>
          {wholeRequestIds && <RequestStoreProducts ids={wholeRequestIds} />}
        </div>
      }
    />
  )
}
