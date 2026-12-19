import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { usePostHog } from '@posthog/react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { appPath } from '../../basePath'
import { errorMessage, isReportableMutationError } from '../../core/error'
import { trackingPath } from '../../core/tracking'
import { rotateTrackingLink } from '../../server/fns'
import { useI18n } from '../i18n'
import { useWorkspaceSlug } from '../workspace'
import { ConfirmDialog } from './ConfirmDialog'
import { CopyButtonLabel, useCopied } from './useCopied'

/** Copies a request's public tracking link, and lets an admin replace it so the old one stops working. */
export function RequestTrackingLink({ requestId, token, canRotate }: { requestId: string; token: string; canRotate: boolean }) {
  const { t } = useI18n()
  const copy = t.tracking.link
  const workspaceSlug = useWorkspaceSlug()
  const queryClient = useQueryClient()
  const posthog = usePostHog()
  const callRotate = useServerFn(rotateTrackingLink)
  const { copied, copy: copyValue } = useCopied()
  const [confirming, setConfirming] = useState(false)
  const rotate = useMutation({
    mutationFn: () => callRotate({ data: { workspaceSlug, id: requestId } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['requests', workspaceSlug] })
      setConfirming(false)
    },
    onError: (error) => {
      if (isReportableMutationError(error)) posthog.captureException(error, { action: 'rotate_tracking_link' })
    },
  })
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t.shell.copyValue(copy.label)}
          onClick={() => copyValue(`${window.location.origin}${appPath(trackingPath(token))}`)}
        >
          <CopyButtonLabel copied={copied} />
        </Button>
        {canRotate && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            <RefreshCw /> {copy.rotate}
          </Button>
        )}
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">{copy.hint}</p>
      <ConfirmDialog
        open={confirming}
        title={copy.rotateTitle}
        description={copy.rotateDescription}
        confirmLabel={copy.rotateConfirm}
        destructive
        pending={rotate.isPending}
        problem={
          rotate.error
            ? { title: copy.rotateFailed, hint: copy.rotateFailedHint, error: errorMessage(rotate.error, copy.rotateFailed) }
            : undefined
        }
        onCancel={() => {
          setConfirming(false)
          rotate.reset()
        }}
        onConfirm={() => rotate.mutate()}
      />
    </>
  )
}
