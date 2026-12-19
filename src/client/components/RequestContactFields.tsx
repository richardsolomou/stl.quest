import { UserRound, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MAX_USER_NAME_LENGTH } from '../../core/identity'
import type { Requester } from '../../core/requester'
import { MAX_EMAIL_ADDRESS_LENGTH } from '../../core/email'
import { requestContact } from '../../core/tracking'
import { useI18n } from '../i18n'

/** An admin's entry of the person without an account a request is for; closed means the request is the admin's own. */
export type RequestContactValues = { open: boolean; name: string; email: string }

export const emptyRequestContact: RequestContactValues = { open: false, name: '', email: '' }

/** The requester to send, null when the request is the admin's own, or undefined when the open fields are not valid yet. */
export function requestContactData(values: RequestContactValues): Requester | null | undefined {
  if (!values.open) return null
  const contact = requestContact(values.name, values.email)
  return contact && { kind: 'contact', ...contact }
}

export function requestContactDirty(values: RequestContactValues) {
  return values.open && Boolean(values.name || values.email)
}

export function RequestContactFields({
  values,
  disabled,
  onChange,
}: {
  values: RequestContactValues
  disabled?: boolean
  onChange: (values: RequestContactValues) => void
}) {
  const { t } = useI18n()
  const copy = t.tracking.contact
  if (!values.open) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="self-start"
        disabled={disabled}
        onClick={() => onChange({ ...values, open: true })}
      >
        <UserRound /> {copy.toggle}
      </Button>
    )
  }
  return (
    <fieldset className="relative flex flex-col gap-3 rounded-lg border border-border p-3" disabled={disabled}>
      <legend className="px-1 font-heading text-xs font-bold tracking-[0.015em] uppercase">{copy.toggle}</legend>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-1 right-1"
        aria-label={copy.remove}
        onClick={() => onChange(emptyRequestContact)}
      >
        <X />
      </Button>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="request-contact-name">{copy.name}</FieldLabel>
          <Input
            id="request-contact-name"
            className="ph-no-capture"
            autoComplete="off"
            value={values.name}
            maxLength={MAX_USER_NAME_LENGTH}
            onChange={(event) => onChange({ ...values, name: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="request-contact-email">{copy.email}</FieldLabel>
          <Input
            id="request-contact-email"
            className="ph-no-capture"
            type="email"
            inputMode="email"
            autoComplete="off"
            value={values.email}
            maxLength={MAX_EMAIL_ADDRESS_LENGTH}
            onChange={(event) => onChange({ ...values, email: event.target.value })}
          />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">{copy.hint}</p>
    </fieldset>
  )
}
