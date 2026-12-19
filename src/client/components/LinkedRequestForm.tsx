import { useEffect, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { PrintType } from '../../core/types'
import { MAX_REQUEST_NAME_LENGTH, MAX_REQUEST_QUANTITY, MAX_REQUEST_SOURCE_URL_LENGTH, MIN_REQUEST_QUANTITY } from '../../core/request'
import type { LinkedRequestValues } from '../linkedRequest'
import { printTypeLabel } from '../fleet'
import { DialogProblem } from './DialogProblem'
import { CoverDrop, CoverPrompt } from './CoverDrop'
import { useI18n } from '../i18n'

export function LinkedRequestForm({
  values,
  printTypes,
  pending,
  validation,
  failure,
  requester,
  onChange,
  onCancel,
  onSubmit,
}: {
  values: LinkedRequestValues
  printTypes: readonly PrintType[]
  pending: boolean
  validation?: string
  failure?: string
  /** Fields for who the request is for, shown after the request's own. */
  requester?: ReactNode
  onChange: (patch: Partial<LinkedRequestValues>) => void
  onCancel: () => void
  onSubmit: (event: React.FormEvent) => void
}) {
  const { t } = useI18n()
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <Field>
        <FieldLabel htmlFor="linked-request-name">{t.requests.fields.title}</FieldLabel>
        <Input
          id="linked-request-name"
          value={values.name}
          onChange={(event) => onChange({ name: event.target.value })}
          maxLength={MAX_REQUEST_NAME_LENGTH}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="linked-request-url">{t.requests.fields.sourceLink}</FieldLabel>
        <Input
          id="linked-request-url"
          type="url"
          inputMode="url"
          value={values.sourceUrl}
          onChange={(event) => onChange({ sourceUrl: event.target.value })}
          placeholder={t.requests.linked.sourcePlaceholder}
          maxLength={MAX_REQUEST_SOURCE_URL_LENGTH}
        />
        <p className="text-xs text-muted-foreground">{t.requests.linked.linkHint}</p>
      </Field>
      <Field>
        <FieldLabel htmlFor="linked-request-cover">{t.requests.cover.label}</FieldLabel>
        <div className="relative">
          <CoverDrop
            id="linked-request-cover"
            label={values.cover ? t.requests.cover.replace : t.requests.cover.choose}
            disabled={pending}
            className="block h-28"
            onImage={(cover) => onChange({ cover })}
          >
            {values.cover ? (
              <ChosenCover file={values.cover} />
            ) : (
              <CoverPrompt prompt={t.requests.cover.prompt} hint={t.requests.cover.hint} />
            )}
          </CoverDrop>
          {values.cover && (
            <Button
              type="button"
              variant="secondary"
              size="icon-sm"
              aria-label={t.requests.cover.remove}
              className="absolute top-2 right-2"
              disabled={pending}
              onClick={() => onChange({ cover: undefined })}
            >
              <X />
            </Button>
          )}
        </div>
      </Field>
      {/* A workspace that prints one type has nothing to choose, so the field gives the row to the copies. */}
      <div className={cn('grid gap-3', printTypes.length > 1 ? 'grid-cols-[minmax(0,1fr)_5.5rem]' : 'grid-cols-[5.5rem]')}>
        {printTypes.length > 1 && (
          <Field>
            <FieldLabel htmlFor="linked-request-print-type">{t.requests.fields.printType}</FieldLabel>
            <Select
              items={printTypes.map((printType) => ({ value: printType, label: printTypeLabel(t, printType) }))}
              value={values.printType}
              onValueChange={(printType) => onChange({ printType: printType ?? '' })}
            >
              <SelectTrigger id="linked-request-print-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {printTypes.map((printType) => (
                  <SelectItem key={printType} value={printType}>
                    {printTypeLabel(t, printType)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="linked-request-quantity">{t.requests.fields.copies}</FieldLabel>
          <Input
            id="linked-request-quantity"
            type="number"
            inputMode="numeric"
            min={MIN_REQUEST_QUANTITY}
            max={MAX_REQUEST_QUANTITY}
            value={values.quantity}
            onChange={(event) => onChange({ quantity: event.target.value })}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="linked-request-notes">{t.requests.fields.notes}</FieldLabel>
        <Textarea
          id="linked-request-notes"
          rows={3}
          value={values.notes}
          onChange={(event) => onChange({ notes: event.target.value })}
          placeholder={t.requests.linked.notesPlaceholder}
        />
      </Field>
      {requester}
      <FieldError>{validation}</FieldError>
      <DialogProblem title={t.requests.linked.failedTitle} hint={t.requests.linked.failedHint} error={failure} />
      <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end [&>*]:w-full sm:[&>*]:w-auto">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          {t.common.cancel}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner />}
          {pending ? t.requests.linked.adding : t.requests.linked.addToQueue}
        </Button>
      </div>
    </form>
  )
}

function ChosenCover({ file }: { file: File }) {
  const [src, setSrc] = useState<string>()
  // Made inside the effect, so a cleanup that revokes one URL is always followed by a fresh one.
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img src={src} alt="" className="size-full rounded-lg border border-ticket-foreground/15 bg-thumb object-contain" />
}
