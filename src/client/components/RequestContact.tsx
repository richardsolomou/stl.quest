import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { usePostHog } from '@posthog/react'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { MAX_EMAIL_ADDRESS_LENGTH } from '../../core/email'
import { isReportableMutationError } from '../../core/error'
import { MAX_USER_NAME_LENGTH } from '../../core/identity'
import { requestContact, type RequestContact as Contact } from '../../core/tracking'
import { setRequestContact } from '../../server/fns'
import { useI18n } from '../i18n'
import { useWorkspaceSlug } from '../workspace'
import { DialogShell } from './DialogShell'
import { SettingNotice, errorNotice } from './SettingNotice'

/**
 * The person without an account a request is for, as admins see it: their address, whether they stopped its emails, and,
 * for an admin, a way to correct the name or address.
 */
export function RequestContact({
  requestId,
  contact,
  unsubscribed,
  canEdit,
}: {
  requestId: string
  contact: Contact
  unsubscribed: boolean
  canEdit: boolean
}) {
  const { t } = useI18n()
  const copy = t.tracking.contact
  const [editing, setEditing] = useState(false)
  return (
    <div className="ph-no-capture mt-0.5 flex flex-col gap-0.5 text-xs text-muted-foreground">
      <p className="flex flex-wrap items-center gap-x-2 break-all">
        <span>
          {t.tracking.link.noAccount} · {contact.email}
        </span>
        {canEdit && (
          <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(true)}>
            <Pencil /> {copy.edit}
          </Button>
        )}
      </p>
      {unsubscribed && <p>{copy.unsubscribed}</p>}
      {editing && <EditContactDialog requestId={requestId} contact={contact} onClose={() => setEditing(false)} />}
    </div>
  )
}

function EditContactDialog({ requestId, contact, onClose }: { requestId: string; contact: Contact; onClose: () => void }) {
  const { t } = useI18n()
  const copy = t.tracking.contact
  const workspaceSlug = useWorkspaceSlug()
  const queryClient = useQueryClient()
  const posthog = usePostHog()
  const callSave = useServerFn(setRequestContact)
  const [values, setValues] = useState(contact)
  const valid = requestContact(values.name, values.email)
  const save = useMutation({
    mutationFn: (next: Contact) => callSave({ data: { workspaceSlug, id: requestId, ...next } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['requests', workspaceSlug] })
      onClose()
    },
    onError: (error) => {
      if (isReportableMutationError(error)) posthog.captureException(error, { action: 'set_request_contact' })
    },
  })
  return (
    <DialogShell
      onClose={onClose}
      title={copy.editTitle}
      description={copy.editDescription}
      preventClose={save.isPending}
      footer={
        <>
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button type="submit" form="request-contact-edit" disabled={!valid || save.isPending}>
            {save.isPending && <Spinner />}
            {copy.save}
          </Button>
        </>
      }
    >
      <form
        id="request-contact-edit"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid) save.mutate(valid)
        }}
      >
        <Field>
          <FieldLabel htmlFor="request-contact-edit-name">{copy.name}</FieldLabel>
          <Input
            id="request-contact-edit-name"
            className="ph-no-capture"
            autoComplete="off"
            value={values.name}
            maxLength={MAX_USER_NAME_LENGTH}
            onChange={(event) => setValues({ ...values, name: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="request-contact-edit-email">{copy.email}</FieldLabel>
          <Input
            id="request-contact-edit-email"
            className="ph-no-capture"
            type="email"
            inputMode="email"
            autoComplete="off"
            value={values.email}
            maxLength={MAX_EMAIL_ADDRESS_LENGTH}
            onChange={(event) => setValues({ ...values, email: event.target.value })}
          />
        </Field>
        {!valid && <p className="text-xs text-muted-foreground">{copy.invalid}</p>}
        {save.error && <SettingNotice notice={errorNotice(copy.saveFailed, t.shell.query.mutationFailed, save.error)} />}
      </form>
    </DialogShell>
  )
}
