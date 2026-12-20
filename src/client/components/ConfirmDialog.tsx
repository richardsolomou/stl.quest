import type { ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { DialogProblem } from './DialogProblem'
import { Spinner } from '@/components/ui/spinner'
import { useI18n } from '../i18n'

export function ConfirmDialog({
  open,
  title,
  description,
  details,
  size = 'default',
  confirmLabel,
  pendingLabel,
  cancelLabel,
  destructive = false,
  pending = false,
  confirmDisabled = false,
  problem,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  description: string
  details?: ReactNode
  size?: 'default' | 'sm' | 'lg'
  confirmLabel: string
  pendingLabel?: string
  cancelLabel?: string
  destructive?: boolean
  pending?: boolean
  confirmDisabled?: boolean
  // A failed confirmation keeps the dialog open and says so here, rather than closing and leaving a toast to explain.
  problem?: { title: string; hint?: string; faultHint?: string; error?: Error | string }
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel()
      }}
    >
      <AlertDialogContent size={size} className="max-h-[calc(100dvh-2rem)] overflow-y-auto" aria-busy={pending}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {details}
        {problem && (
          <DialogProblem
            title={problem.title}
            hint={problem.hint}
            faultHint={problem.faultHint}
            error={problem.error ?? t.shell.confirm.noDetail}
          />
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel ?? t.common.cancel}</AlertDialogCancel>
          <AlertDialogAction disabled={pending || confirmDisabled} variant={destructive ? 'destructive' : 'default'} onClick={onConfirm}>
            {pending && <Spinner />}
            {pending ? (pendingLabel ?? `${confirmLabel}…`) : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
