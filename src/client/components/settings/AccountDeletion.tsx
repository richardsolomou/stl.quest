import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { usePostHog } from '@posthog/react'
import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { appPath } from '../../../basePath'
import type { Identity } from '../../../core/types'
import { deleteOwnAccount } from '../../../server/fns'
import { useI18n } from '../../i18n'
import { accountDeletionPreviewQuery } from '../../queries'
import { ConfirmDialog } from '../ConfirmDialog'
import { QueryState } from '../QueryState'
import { SettingsSection } from './SettingsLayout'

const sameEmail = (typed: string, email: string) => typed.trim().toLowerCase() === email.toLowerCase()

/** Lets a signed-in user delete their own account, after showing what blocks it or goes with it. */
export function AccountDeletion({ me, hosted }: { me: Identity; hosted: boolean }) {
  const { t, locale } = useI18n()
  const copy = t.account.deletion
  const posthog = usePostHog()
  const preview = useQuery({ ...accountDeletionPreviewQuery(), enabled: !me.impersonatedBy })
  const callDelete = useServerFn(deleteOwnAccount)
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const deletion = useMutation({
    mutationFn: () => callDelete(),
    onSuccess: () => {
      posthog.reset()
      // A full load drops every cached query of the deleted account.
      window.location.assign(appPath('/'))
    },
  })
  const names = (workspaces: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(workspaces)
  const blocked = preview.data && preview.data.blockingWorkspaces.length > 0

  return (
    <SettingsSection tone="danger" title={copy.title} description={copy.description}>
      {me.impersonatedBy ? (
        <Blocked heading={copy.heading} reason={copy.impersonating} />
      ) : !preview.data ? (
        <QueryState
          loading={preview.isPending}
          error={preview.error}
          loadingLabel={copy.checking}
          errorTitle={copy.checkFailed}
          onRetry={() => void preview.refetch()}
        />
      ) : preview.data.lastSuperAdmin ? (
        <Blocked heading={copy.heading} reason={hosted ? copy.lastHostedSuperAdmin : copy.lastSuperAdmin} />
      ) : blocked ? (
        <Blocked heading={copy.heading} reason={copy.blocked(names(preview.data.blockingWorkspaces))} />
      ) : (
        <div className="flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-start">
          <div>
            <h3 className="font-medium">{copy.heading}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{copy.irreversible}</p>
          </div>
          <Button type="button" variant="destructive" onClick={() => setOpen(true)}>
            {copy.action}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={open}
        title={copy.dialogTitle}
        description={copy.dialogDescription}
        details={
          <div className="flex flex-col gap-3">
            {preview.data && preview.data.deletedWorkspaces.length > 0 && (
              <p className="text-sm">{copy.deletesWorkspaces(names(preview.data.deletedWorkspaces))}</p>
            )}
            {preview.data?.cancelsSubscription && <p className="text-sm">{copy.cancelsSubscription}</p>}
            <Field>
              <FieldLabel htmlFor="delete-account-confirmation">{copy.emailLabel}</FieldLabel>
              <Input
                id="delete-account-confirmation"
                className="ph-no-capture"
                type="email"
                value={confirmation}
                disabled={deletion.isPending}
                autoComplete="off"
                onChange={(event) => setConfirmation(event.target.value)}
              />
              <FieldDescription className="ph-no-capture">{copy.emailHint(me.email)}</FieldDescription>
              <FieldError>{deletion.error?.message}</FieldError>
            </Field>
          </div>
        }
        confirmLabel={copy.action}
        pendingLabel={copy.deleting}
        destructive
        pending={deletion.isPending}
        confirmDisabled={!sameEmail(confirmation, me.email)}
        onConfirm={() => deletion.mutate()}
        onCancel={() => {
          setOpen(false)
          setConfirmation('')
          deletion.reset()
        }}
      />
    </SettingsSection>
  )
}

// Nothing can be done here yet, so there is no button to tap: just what is blocked and why.
function Blocked({ heading, reason }: { heading: string; reason: string }) {
  return (
    <div className="flex items-start gap-3">
      <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div>
        <h3 className="font-medium">{heading}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{reason}</p>
      </div>
    </div>
  )
}
