import { Fragment, useEffect, useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { usePostHog } from '@posthog/react'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import type { Person, PrinterSummary, PublicPrintRequest } from '../../core/types'
import {
  canAttachModel,
  MAX_REQUEST_NAME_LENGTH,
  MAX_REQUEST_QUANTITY,
  MAX_REQUEST_SOURCE_URL_LENGTH,
  MIN_REQUEST_QUANTITY,
} from '../../core/request'
import { deleteRequest, moveCopies, updateRequest } from '../../server/fns'
import { DialogProblem } from './DialogProblem'
import { DialogShell } from './DialogShell'
import { ConfirmDialog } from './ConfirmDialog'
import { RequestDetails } from './RequestDetails'
import { RequestDownloadButton } from './RequestDownloadButton'
import { RequestStoreProducts } from './RequestStoreProducts'
import { MoveDialog } from './MoveDialog'
import { AddOptionalFieldButton, RemovableField } from './OptionalFieldControls'
import { printTypeLabel, requestPrintTypeChoices } from '../fleet'
import { errorMessage, isReportableMutationError, shownFailure } from '../../core/error'
import { removeRequestFromQueries, restoreRequestQueries } from '../queries'
import {
  requestChangedFields,
  requestEditorDirty,
  requestEditorValues,
  requestUpdateData,
  type RequestEditorValues,
} from '../requestEditor'
import { useWorkspacePrintTypes, useWorkspaceSlug } from '../workspace'
import { useModelAttachment } from '../modelAttachment'
import { useRequestCover } from '../requestCover'
import { droppedFileRole } from '../coverImage'
import { workflow } from '../../core/workflow'
import { estimatePending, formatEstimateMaterial, formatEstimateTime } from '../../core/printEstimates'
import { RequestModelField } from './RequestModelField'
import { RequestMaterialField } from './RequestMaterial'
import { useI18n } from '../i18n'
import { statusText, type Messages } from '../../core/i18n'

export function RequestModal({
  request,
  people,
  hideRequester,
  isAdmin,
  printers,
  uploadsEnabled,
  droppedFile,
  onDroppedFileHandled,
  onClose,
}: {
  request: PublicPrintRequest
  people: Person[]
  hideRequester: boolean
  isAdmin: boolean
  printers: PrinterSummary[]
  uploadsEnabled: boolean
  droppedFile?: File
  onDroppedFileHandled: () => void
  onClose: () => void
}) {
  const { t, locale } = useI18n()
  const workspaceSlug = useWorkspaceSlug()
  const editFormId = useId()
  // Requesters may adjust their own request until any copy starts.
  const canEdit = request.canEdit
  const posthog = usePostHog()
  const callUpdate = useServerFn(updateRequest)
  const callDelete = useServerFn(deleteRequest)
  const callMoveCopies = useServerFn(moveCopies)
  const queryClient = useQueryClient()
  const attachment = useModelAttachment(request)
  const cover = useRequestCover(request)
  const canAttach = canAttachModel(request, uploadsEnabled)
  // A file dropped while this dialog is open belongs to this print, not to a new one.
  useEffect(() => {
    if (!droppedFile) return
    onDroppedFileHandled()
    if (!canAttach) return
    const role = droppedFileRole(request, droppedFile.type)
    if (role === 'cover' && !editing) cover.choose(droppedFile)
    if (role !== 'model') return
    attachment.choose(droppedFile)
    setEditing(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [droppedFile])
  const [values, setValues] = useState(() => requestEditorValues(request))
  const [editing, setEditing] = useState(false)
  const patchValues = (patch: Partial<RequestEditorValues>) => setValues((current) => ({ ...current, ...patch }))
  const [notesOpen, setNotesOpen] = useState(Boolean(request.notes))
  const [sourceOpen, setSourceOpen] = useState(Boolean(request.sourceUrl))
  const [error, setError] = useState('')
  const [saveFailure, setSaveFailure] = useState<Error | string>()
  const [confirmation, setConfirmation] = useState<'discard' | 'cancel' | 'delete' | null>(null)
  const [moveOpen, setMoveOpen] = useState(false)
  const printTypes = requestPrintTypeChoices(useWorkspacePrintTypes(), request.printType)
  const selectedPrinter =
    request.printer?.id === values.printerId ? request.printer : printers.find((printer) => printer.id === values.printerId)
  const automaticEstimate = {
    material: request.automaticEstimatedMaterial,
    materialUnit: request.estimatedMaterialUnit,
    minutes: request.automaticEstimatedPrintMinutes,
  }

  const updateMutation = useMutation({
    mutationFn: callUpdate,
    onSuccess: () => {
      const changedFields = requestChangedFields(request, values)
      posthog.capture('request_updated', {
        print_type: values.printType,
        changed_fields: changedFields,
        changed_field_count: changedFields.length,
        has_started: Object.entries(request.counts).some(([status, count]) => status !== 'todo' && count > 0),
      })
    },
    onError: (failure) => {
      if (isReportableMutationError(failure)) posthog.captureException(failure, { action: 'update_request', print_type: values.printType })
    },
  })
  const deleteMutation = useMutation({
    mutationFn: callDelete,
    onMutate: async ({ data }) => {
      const snapshots = await removeRequestFromQueries(queryClient, workspaceSlug, data.id)
      onClose()
      return snapshots
    },
    onError: (failure, _variables, snapshots) => {
      if (snapshots) restoreRequestQueries(queryClient, snapshots)
      if (isReportableMutationError(failure)) posthog.captureException(failure, { action: 'delete_request', print_type: request.printType })
    },
  })
  const moveMutation = useMutation({
    mutationFn: callMoveCopies,
    onError: (failure) => {
      if (isReportableMutationError(failure))
        posthog.captureException(failure, { action: 'move_request_copies', print_type: request.printType, from: 'todo', to: 'up_next' })
    },
  })
  const busy = updateMutation.isPending || deleteMutation.isPending || moveMutation.isPending || attachment.uploading
  const queuedCopies = request.counts.todo ?? 0

  const dirty = requestEditorDirty(request, values, attachment.staged)

  const requestClose = () => {
    if (dirty) setConfirmation('discard')
    else onClose()
  }
  // Cancel leaves edit mode for the print as it was, rather than closing the dialog.
  const stopEditing = () => {
    setValues(requestEditorValues(request))
    attachment.reset()
    setError('')
    setSaveFailure(undefined)
    setEditing(false)
  }
  const requestCancel = () => {
    if (dirty) setConfirmation('cancel')
    else stopEditing()
  }

  // Fields go first: an upload that fails afterwards leaves the dialog open on a saved print with the
  // model it already had, rather than throwing away edits the requester has to type again.
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setSaveFailure(undefined)
    if (attachment.incomplete) {
      setError(t.requests.validation.replacementMissing)
      return
    }
    const data = requestUpdateData(workspaceSlug, request, values, isAdmin)
    if (!data) {
      setError(t.requests.validation.choosePrintType)
      return
    }
    if (requestEditorDirty(request, values)) {
      try {
        await updateMutation.mutateAsync({ data })
      } catch (failure) {
        setSaveFailure(shownFailure(failure, t.requests.modal.saveRejected))
        return
      }
    }
    const uploaded = attachment.staged.file !== undefined
    const uploadFailure = await attachment.upload(values.printType)
    if (uploadFailure) {
      setSaveFailure(uploadFailure)
      return
    }
    await queryClient.invalidateQueries({ queryKey: ['requests'] })
    // A new model comes back without its preview or estimate, so the dialog stays open on the print it
    // now has and shows that work finishing rather than dropping the requester back on the board.
    if (!uploaded) return onClose()
    attachment.reset()
    setEditing(false)
  }

  const remove = () => setConfirmation('delete')

  const moveAction = isAdmin && queuedCopies > 0 && (
    <Button type="button" variant="outline" disabled={busy} onClick={() => setMoveOpen(true)}>
      {t.requests.actions.move}
    </Button>
  )
  // Distinct keys stop React reusing the Edit button as the submit button, which would submit the form on the same click.
  const viewActions = (request.hasFile || moveAction || canEdit) && (
    <Fragment key="view">
      {request.hasFile && <RequestDownloadButton request={request} isAdmin={isAdmin} />}
      {moveAction}
      {canEdit && (
        <Button type="button" onClick={() => setEditing(true)}>
          <Pencil /> {t.common.edit}
        </Button>
      )}
    </Fragment>
  )
  const editActions = (
    <Fragment key="edit">
      {request.canDelete && (
        <Button type="button" variant="destructive" onClick={remove} disabled={busy}>
          {t.common.delete}
        </Button>
      )}
      {moveAction}
      <Button type="button" variant="outline" onClick={requestCancel} disabled={busy}>
        {t.common.cancel}
      </Button>
      <Button type="submit" form={editFormId} disabled={busy}>
        {busy && <Spinner />}
        {attachment.uploading
          ? t.requests.modal.uploadingModel(attachment.progress)
          : busy
            ? t.common.saving
            : t.requests.modal.saveChanges}
      </Button>
    </Fragment>
  )

  return (
    <>
      <DialogShell
        onClose={requestClose}
        title={request.name}
        className="bg-ticket text-ticket-foreground sm:max-w-[880px]"
        contentClassName="md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] md:gap-5 md:space-y-0"
        focusDialog
        preventClose={busy}
        footer={editing ? editActions : viewActions}
      >
        <div className="max-md:[&_.viewer]:aspect-video md:sticky md:top-0 md:self-start md:[&_.viewer]:mb-0">
          <RequestModelField
            request={request}
            editing={editing && canAttach}
            attachment={attachment}
            cover={canAttach && !editing && !request.hasFile ? cover : undefined}
          />
        </div>

        {!editing && (
          <RequestDetails request={request} people={people} hideRequester={hideRequester} showCost={isAdmin} isAdmin={isAdmin} />
        )}

        {canEdit && editing && (
          <form id={editFormId} className="min-w-0 space-y-3" onSubmit={save}>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_5.5rem] [&>[data-slot=field]]:min-w-0">
              <Field>
                <FieldLabel htmlFor="request-name">{t.requests.fields.name}</FieldLabel>
                <Input
                  id="request-name"
                  value={values.name}
                  onChange={(event) => patchValues({ name: event.target.value })}
                  maxLength={MAX_REQUEST_NAME_LENGTH}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="request-qty">{t.requests.fields.copies}</FieldLabel>
                <Input
                  id="request-qty"
                  type="number"
                  inputMode="numeric"
                  min={MIN_REQUEST_QUANTITY}
                  max={MAX_REQUEST_QUANTITY}
                  value={values.quantity}
                  onChange={(event) => patchValues({ quantity: event.target.value })}
                />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 [&>[data-slot=field]]:min-w-0">
              {printTypes.length > 1 && (
                <Field>
                  <FieldLabel htmlFor="request-print-type">{t.requests.fields.printType}</FieldLabel>
                  <Select
                    items={printTypes.map((value) => ({ value, label: printTypeLabel(t, value) }))}
                    value={values.printType}
                    onValueChange={(value) => {
                      patchValues({ printType: value ?? '', printerId: '', ...(value !== values.printType && { materialId: '' }) })
                    }}
                  >
                    <SelectTrigger id="request-print-type" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {printTypes.map((value) => (
                        <SelectItem key={value} value={value}>
                          {printTypeLabel(t, value)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {isAdmin && (
                <Field>
                  <FieldLabel htmlFor="request-printer">{t.requests.fields.printer}</FieldLabel>
                  <Select
                    value={values.printerId || null}
                    onValueChange={(value) => {
                      const nextPrinter = printers.find((printer) => printer.id === value)
                      patchValues({
                        printerId: nextPrinter?.id ?? '',
                        ...(nextPrinter ? { printType: nextPrinter.printType } : {}),
                        ...(nextPrinter && nextPrinter.printType !== values.printType && { materialId: '' }),
                      })
                    }}
                  >
                    <SelectTrigger id="request-printer" className="w-full" aria-label={t.requests.fields.printer}>
                      <SelectValue>
                        {selectedPrinter
                          ? selectedPrinter.name
                          : request.fitState === 'none'
                            ? t.requests.modal.noCompatiblePrinter
                            : t.requests.modal.bestAvailablePrinter}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {printers.map((printer) => (
                        <SelectItem key={printer.id} value={printer.id}>
                          {printer.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {isAdmin && values.printType && (
                <RequestMaterialField
                  printType={values.printType}
                  value={values.materialId}
                  onChange={(materialId) => patchValues({ materialId })}
                />
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 [&>[data-slot=field]]:min-w-0">
              <Field>
                <FieldLabel htmlFor="request-material-estimate">
                  {t.requests.modal.material(automaticEstimate?.materialUnit ?? (values.printType === 'resin' ? 'ml' : 'g'))}
                </FieldLabel>
                <Input
                  id="request-material-estimate"
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="any"
                  value={values.estimatedMaterial}
                  placeholder={
                    automaticEstimate?.material === undefined
                      ? estimatePlaceholder(t, request)
                      : `≈${formatEstimateMaterial(automaticEstimate.material, locale)}`
                  }
                  onChange={(event) => patchValues({ estimatedMaterial: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="request-time-estimate">{t.requests.modal.printTimeMinutes}</FieldLabel>
                <Input
                  id="request-time-estimate"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  step="1"
                  value={values.estimatedMinutes}
                  placeholder={
                    automaticEstimate?.minutes === undefined
                      ? estimatePlaceholder(t, request)
                      : `≈${formatEstimateTime(automaticEstimate.minutes, t.requests)}`
                  }
                  onChange={(event) => patchValues({ estimatedMinutes: event.target.value })}
                />
              </Field>
              <p className="text-xs text-muted-foreground sm:col-span-2">{t.requests.modal.estimateHint}</p>
            </div>
            {notesOpen && (
              <RemovableField
                removeLabel={t.requests.fields.removeNote}
                onRemove={() => {
                  setNotesOpen(false)
                  patchValues({ notes: '' })
                }}
              >
                <Field className="min-w-0 flex-1">
                  <FieldLabel htmlFor="request-notes">{t.requests.fields.notes}</FieldLabel>
                  <Textarea
                    id="request-notes"
                    rows={3}
                    value={values.notes}
                    onChange={(event) => patchValues({ notes: event.target.value })}
                    placeholder={t.requests.fields.notesPlaceholder}
                  />
                </Field>
              </RemovableField>
            )}
            {sourceOpen && (
              <RemovableField
                removeLabel={t.requests.fields.removeLink}
                onRemove={
                  request.hasFile
                    ? () => {
                        setSourceOpen(false)
                        patchValues({ sourceUrl: '' })
                      }
                    : undefined
                }
              >
                <Field className="min-w-0 flex-1">
                  <FieldLabel htmlFor="request-source">{t.requests.fields.sourceLink}</FieldLabel>
                  <Input
                    id="request-source"
                    type="url"
                    inputMode="url"
                    value={values.sourceUrl}
                    onChange={(event) => patchValues({ sourceUrl: event.target.value })}
                    placeholder={t.requests.fields.sourcePlaceholder}
                    maxLength={MAX_REQUEST_SOURCE_URL_LENGTH}
                  />
                </Field>
              </RemovableField>
            )}
            {(!notesOpen || !sourceOpen) && (
              <div className="grid gap-1 sm:flex sm:flex-wrap sm:gap-x-3">
                {!notesOpen && <AddOptionalFieldButton label={t.requests.fields.addNote} onClick={() => setNotesOpen(true)} />}
                {!sourceOpen && <AddOptionalFieldButton label={t.requests.fields.addLink} onClick={() => setSourceOpen(true)} />}
              </div>
            )}
            <FieldError>{error}</FieldError>
            <DialogProblem title={t.requests.modal.saveFailedTitle} faultHint={t.requests.modal.saveFailedHint} error={saveFailure} />
          </form>
        )}
      </DialogShell>
      {moveOpen && (
        <MoveDialog
          requestName={request.name}
          destinations={workflow.statuses.slice(1).map(({ id }) => ({ id, label: statusText(t, 'label', id) }))}
          max={queuedCopies}
          pending={moveMutation.isPending}
          error={moveMutation.error ? errorMessage(moveMutation.error, t.requests.modal.moveRejected) : undefined}
          onCancel={() => setMoveOpen(false)}
          onConfirm={(count, destination) => {
            if (!destination) return
            moveMutation.mutate({ data: { workspaceSlug, id: request.id, from: 'todo', to: destination, count } }, { onSuccess: onClose })
          }}
        />
      )}
      <ConfirmDialog
        open={confirmation !== null}
        title={confirmation === 'delete' ? t.requests.modal.deleteTitle(request.name) : t.requests.modal.discardTitle}
        description={
          confirmation === 'delete'
            ? request.hasFile
              ? t.requests.modal.deleteWithModel
              : t.requests.modal.deleteLinked
            : t.requests.modal.discardDescription
        }
        confirmLabel={confirmation === 'delete' ? t.requests.modal.deleteConfirm : t.requests.modal.discard}
        details={confirmation === 'delete' && isAdmin ? <RequestStoreProducts ids={[request.id]} /> : undefined}
        destructive
        pending={deleteMutation.isPending}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation === 'delete') deleteMutation.mutate({ data: { workspaceSlug, id: request.id } })
          else if (confirmation === 'cancel') {
            stopEditing()
            setConfirmation(null)
          } else onClose()
        }}
      />
    </>
  )
}

function estimatePlaceholder(t: Messages, request: PublicPrintRequest) {
  return estimatePending(request) ? t.requests.modal.calculating : t.requests.modal.notAvailable
}
