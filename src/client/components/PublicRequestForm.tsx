import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { CircleAlert, CircleCheck, FileBox, Send, Upload } from 'lucide-react'
import { useDropzone } from 'react-dropzone'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { MODEL_FILE_TYPES, modelFormat } from '../../core/assetKeys'
import { formatBytes } from '../../core/format'
import { errorMessage } from '../../core/error'
import { MAX_USER_NAME_LENGTH } from '../../core/identity'
import {
  MAX_REQUEST_NOTES_LENGTH,
  MAX_REQUEST_QUANTITY,
  MAX_REQUEST_SOURCE_URL_LENGTH,
  MIN_REQUEST_QUANTITY,
  normalizeRequestQuantity,
  validSourceUrl,
} from '../../core/request'
import { requestContact } from '../../core/tracking'
import { submitPublicRequest } from '../../server/fns'
import {
  accentForeground,
  PUBLIC_FORM_TOKEN_HEADER,
  PUBLIC_UPLOAD_LIMITS,
  PUBLIC_UPLOAD_PATH,
  type PublicModel,
  type PublicQuoteRequest,
  type PublicRequestModel,
} from '../../core/requestForm'
import type { PrintType } from '../../core/types'
import { isIOS } from '../device'
import { printTypeLabel } from '../fleet'
import { useI18n } from '../i18n'
import { publicModelQuery, publicQuoteQuery, type PublicRequestFormView } from '../queries'
import { uploadFile } from '../uploads'
import { useTypedBeforeHydration } from '../useTypedBeforeHydration'
import { AuthTicket } from './AuthTicket'
import { ColourSwatch } from './ColourSwatch'
import { Turnstile } from './Turnstile'
import { uploadResponse } from './uploadTransport'
import { NumberInput } from './priceCalculator/fields'
import { formatMoney } from './priceCalculator/format'

type Measurement =
  | { status: 'idle' }
  | { status: 'uploading'; fileName: string; percent: number }
  | { status: 'measuring'; fileName: string }
  | { status: 'measured'; uploadId: string; model: PublicModel }
  | { status: 'failed'; message: string }

type Sent = { email: string; confirmation: 'sent' | 'unavailable' }

/**
 * The signed-out request form: a model the server measures or a link to one, the choices the workspace offers, its price
 * when the workspace shows prices, and the visitor's details, sent as a request.
 */
export function PublicRequestForm({ workspaceSlug, form }: { workspaceSlug: string; form: PublicRequestFormView }) {
  const { t } = useI18n()
  const copy = t.requestForm.page
  const [sent, setSent] = useState<Sent>()
  const accent = form.accentColor
    ? ({
        '--primary': form.accentColor,
        '--primary-foreground': accentForeground(form.accentColor),
        '--ring': form.accentColor,
      } as CSSProperties)
    : undefined
  const hours = PUBLIC_UPLOAD_LIMITS.ttlMs / 3_600_000
  return (
    // The workspace's accent replaces the application's red on the form's buttons, focus rings, and choices.
    <div style={accent}>
      <AuthTicket
        title={
          <span className="flex items-center gap-3">
            {form.logo && <img src={form.logo} alt="" className="size-10 shrink-0 rounded-[3px] object-contain" />}
            <span className="min-w-0">{copy.title(form.workspaceName)}</span>
          </span>
        }
        description={sent ? undefined : form.showPrices ? copy.descriptionPriced(hours) : copy.description(hours)}
      >
        {sent ? (
          <SentNotice
            sent={sent}
            workspaceName={form.workspaceName}
            // The fields unmount while the notice shows, so the next request starts on a fresh form.
            onAnother={() => setSent(undefined)}
          />
        ) : (
          <RequestFields workspaceSlug={workspaceSlug} form={form} onSent={setSent} />
        )}
      </AuthTicket>
    </div>
  )
}

function RequestFields({
  workspaceSlug,
  form,
  onSent,
}: {
  workspaceSlug: string
  form: PublicRequestFormView
  onSent: (sent: Sent) => void
}) {
  const { t } = useI18n()
  const copy = t.requestForm.page
  const [measurement, setMeasurement] = useState<Measurement>({ status: 'idle' })
  const [source, setSource] = useState<'file' | 'link'>('file')
  const [printType, setPrintType] = useState<PrintType>(form.printTypes[0])
  const materials = form.materials.filter((material) => material.printType === printType)
  const [chosenMaterialId, setMaterialId] = useState<string>()
  const materialId = materials.find(({ id }) => id === chosenMaterialId)?.id ?? materials[0]?.id
  const [quantity, setQuantity] = useState(1)
  const [sourceUrl, setSourceUrl] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [notes, setNotes] = useState('')
  const [website, setWebsite] = useState('')
  const [captchaToken, setCaptchaToken] = useState<string>()
  const [captchaRound, setCaptchaRound] = useState(0)
  const [captchaUnavailable, setCaptchaUnavailable] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [invalid, setInvalid] = useState<'sourceUrl' | 'contact'>()
  const callSubmit = useServerFn(submitPublicRequest)
  const formRef = useTypedBeforeHydration(
    ['public-request-quantity', 'public-request-notes', 'public-request-name', 'public-request-email', 'public-request-website'],
    (field, value) => {
      if (field === 'public-request-quantity') setQuantity(normalizeRequestQuantity(Number(value)))
      else if (field === 'public-request-notes') setNotes(value)
      else if (field === 'public-request-name') setName(value)
      else if (field === 'public-request-email') setEmail(value)
      // A bot that filled in every field this early is still told apart.
      else setWebsite(value)
    },
  )

  const queryClient = useQueryClient()
  const previous = useRef<AbortController>(undefined)
  const finished = useRef<string>(undefined)
  // A finished upload is deleted outright: aborting only cancels one still on its way.
  const discard = (url: string) =>
    void fetch(url, { method: 'DELETE', headers: { 'tus-resumable': '1.0.0', [PUBLIC_FORM_TOKEN_HEADER]: form.formToken } }).catch(
      () => undefined,
    )

  const measure = async (file: File) => {
    if (!modelFormat(file.name)) return setMeasurement({ status: 'failed', message: copy.unsupported })
    if (file.size > PUBLIC_UPLOAD_LIMITS.maxBytes)
      return setMeasurement({ status: 'failed', message: copy.tooLarge(formatBytes(PUBLIC_UPLOAD_LIMITS.maxBytes)) })
    // The model being replaced stops holding one of the workspace's guest uploads.
    previous.current?.abort()
    if (finished.current) discard(finished.current)
    finished.current = undefined
    const controller = new AbortController()
    previous.current = controller
    setMeasurement({ status: 'uploading', fileName: file.name, percent: 0 })
    try {
      const url = await uploadFile(file, {
        endpoint: PUBLIC_UPLOAD_PATH,
        headers: { [PUBLIC_FORM_TOKEN_HEADER]: form.formToken },
        signal: controller.signal,
        // The server answers a refusal on purpose, so only a dropped connection is worth sending again.
        shouldRetry: (status) => status === undefined || status >= 500,
        onProgress: ({ sent, total }) =>
          !controller.signal.aborted &&
          setMeasurement(
            sent < total
              ? { status: 'uploading', fileName: file.name, percent: Math.floor((sent / total) * 100) }
              : { status: 'measuring', fileName: file.name },
          ),
      })
      // Another model replaced this one while its upload was finishing.
      if (controller.signal.aborted) return discard(url)
      finished.current = url
      const uploadId = url.split('/').at(-1)!
      const model = await queryClient.fetchQuery(publicModelQuery(workspaceSlug, uploadId))
      if (controller.signal.aborted) return
      setMeasurement(model ? { status: 'measured', uploadId, model } : { status: 'failed', message: copy.expired })
    } catch (error) {
      if (controller.signal.aborted) return
      setMeasurement({ status: 'failed', message: uploadProblem(copy, error) })
    }
  }

  const model: PublicRequestModel | undefined =
    source === 'link' ? { sourceUrl: sourceUrl.trim() } : measurement.status === 'measured' ? { uploadId: measurement.uploadId } : undefined
  const needsCaptcha = Boolean(form.captchaSiteKey)

  const send = async (event: FormEvent) => {
    event.preventDefault()
    setProblem(undefined)
    if (!model) return
    if ('sourceUrl' in model && !validSourceUrl(model.sourceUrl)) return setInvalid('sourceUrl')
    if (!requestContact(name, email)) return setInvalid('contact')
    setInvalid(undefined)
    setSending(true)
    try {
      const result = await callSubmit({
        data: {
          workspaceSlug,
          model,
          printType,
          materialId,
          quantity,
          notes: notes.trim() || undefined,
          contact: { name, email },
          website: website || undefined,
          captchaToken,
        },
      })
      if (result.status === 'submitted') {
        // The request keeps the upload now, so leaving or replacing the model no longer deletes it.
        finished.current = undefined
        return onSent({ email: email.trim(), confirmation: result.confirmation })
      }
      if (result.status === 'rate-limited') setProblem(copy.sendRateLimited(result.retryAfterSeconds))
      else if (result.status === 'captcha') setProblem(copy.captcha)
      else if (result.status === 'dailyLimit') setProblem(copy.dailyLimit(form.workspaceName))
      else if (result.status === 'unconfirmed') setProblem(copy.unconfirmed)
      else setMeasurement({ status: 'failed', message: copy.expired })
    } catch (error) {
      setProblem(errorMessage(error, copy.sendFailed))
    } finally {
      setSending(false)
      // The server spends a check's token on every attempt, so the next one needs a new check.
      if (needsCaptcha) setCaptchaRound((value) => value + 1)
    }
  }

  return (
    <form ref={formRef} onSubmit={(event) => void send(event)} noValidate>
      <CardContent className="flex flex-col gap-5">
        <Field>
          <SegmentedControl
            legend={copy.source}
            value={source}
            options={[
              { value: 'file', label: copy.sourceFile },
              { value: 'link', label: copy.sourceLink },
            ]}
            onChange={setSource}
          />
        </Field>
        {source === 'file' ? (
          <ModelPicker measurement={measurement} onFile={(file) => void measure(file)} />
        ) : (
          <Field data-invalid={invalid === 'sourceUrl' || undefined}>
            <FieldLabel htmlFor="public-request-source">{copy.sourceUrl}</FieldLabel>
            <Input
              id="public-request-source"
              type="url"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              placeholder="https://"
              maxLength={MAX_REQUEST_SOURCE_URL_LENGTH}
              value={sourceUrl}
              aria-invalid={invalid === 'sourceUrl' || undefined}
              onChange={(event) => {
                setSourceUrl(event.target.value)
                if (invalid === 'sourceUrl') setInvalid(undefined)
              }}
            />
            {invalid === 'sourceUrl' ? (
              <FieldError>{copy.invalidSourceUrl}</FieldError>
            ) : (
              <FieldDescription>{copy.sourceUrlHint}</FieldDescription>
            )}
          </Field>
        )}
        {form.printTypes.length > 1 && (
          <Field>
            <SegmentedControl
              legend={copy.printType}
              value={printType}
              options={form.printTypes.map((value) => ({ value, label: printTypeLabel(t, value) }))}
              onChange={setPrintType}
            />
          </Field>
        )}
        {materials.length > 1 && (
          <Field>
            <FieldLabel htmlFor="public-request-material">{copy.material}</FieldLabel>
            <Select
              items={materials.map((material) => ({ value: material.id, label: material.name }))}
              value={materialId}
              onValueChange={(id) => id && setMaterialId(id)}
            >
              <SelectTrigger id="public-request-material" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {materials.map((material) => (
                  <SelectItem key={material.id} value={material.id}>
                    <span className="flex min-w-0 items-center gap-2">
                      {material.colourHex && <ColourSwatch hex={material.colourHex} />}
                      <span className="truncate">{material.name}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="public-request-quantity">{copy.quantity}</FieldLabel>
          <NumberInput
            id="public-request-quantity"
            className="w-28"
            value={quantity}
            min={MIN_REQUEST_QUANTITY}
            max={MAX_REQUEST_QUANTITY}
            step={1}
            onChange={(value) => setQuantity(normalizeRequestQuantity(value))}
          />
        </Field>
        {form.showPrices && source === 'file' && measurement.status === 'measured' && (
          <Estimate
            workspaceSlug={workspaceSlug}
            workspaceName={form.workspaceName}
            priceNote={form.priceNote}
            choices={{ uploadId: measurement.uploadId, printType, materialId, quantity }}
          />
        )}
        <Field>
          <FieldLabel htmlFor="public-request-notes">{copy.notes}</FieldLabel>
          <Textarea
            id="public-request-notes"
            rows={3}
            maxLength={MAX_REQUEST_NOTES_LENGTH}
            placeholder={copy.notesPlaceholder}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
        <fieldset className="flex flex-col gap-3 border-t border-dashed border-ticket-foreground/20 pt-5">
          <legend className="float-left mb-1 font-heading text-xs font-bold tracking-[0.015em] uppercase">{copy.details}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field data-invalid={(invalid === 'contact' && !name.trim()) || undefined}>
              <FieldLabel htmlFor="public-request-name">{copy.name}</FieldLabel>
              <Input
                id="public-request-name"
                autoComplete="name"
                maxLength={MAX_USER_NAME_LENGTH}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field data-invalid={invalid === 'contact' || undefined}>
              <FieldLabel htmlFor="public-request-email">{copy.email}</FieldLabel>
              <Input
                id="public-request-email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                maxLength={320}
                value={email}
                aria-invalid={invalid === 'contact' || undefined}
                onChange={(event) => setEmail(event.target.value)}
              />
            </Field>
          </div>
          {invalid === 'contact' ? <FieldError>{copy.invalidContact}</FieldError> : <FieldDescription>{copy.emailHint}</FieldDescription>}
          {/* Off screen and out of the tab order, so only a bot that fills in every field fills this in. */}
          <div aria-hidden="true" className="absolute -left-[10000px] size-px overflow-hidden">
            <label htmlFor="public-request-website">{copy.website}</label>
            <input
              id="public-request-website"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
            />
          </div>
        </fieldset>
        {form.captchaSiteKey &&
          (captchaUnavailable ? (
            <Problem message={copy.captchaFailed} />
          ) : (
            <Turnstile
              siteKey={form.captchaSiteKey}
              round={captchaRound}
              onToken={setCaptchaToken}
              onUnavailable={() => setCaptchaUnavailable(true)}
            />
          ))}
        {problem && <Problem message={problem} />}
        <Button
          type="submit"
          className="self-start"
          disabled={!model || sending || (needsCaptcha && !captchaToken) || (source === 'link' && !sourceUrl.trim())}
        >
          {sending ? <Spinner /> : <Send />}
          {sending ? copy.sending : copy.send}
        </Button>
      </CardContent>
    </form>
  )
}

/** What the visitor sees once their request is in: where to confirm it, or that the workspace will be in touch. */
function SentNotice({ sent, workspaceName, onAnother }: { sent: Sent; workspaceName: string; onAnother: () => void }) {
  const { t } = useI18n()
  const copy = t.requestForm.page
  return (
    <CardContent className="flex flex-col items-start gap-4">
      <output className="flex items-start gap-3">
        <CircleCheck className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <span className="flex flex-col gap-1">
          <span className="font-heading text-lg font-bold">{copy.sent}</span>
          <span className="text-sm">{sent.confirmation === 'sent' ? copy.checkEmail(sent.email) : copy.received(workspaceName)}</span>
        </span>
      </output>
      <Button type="button" variant="outline" size="sm" onClick={onAnother}>
        {copy.another}
      </Button>
    </CardContent>
  )
}

/** What to tell the visitor when their upload was refused or failed, from the status the server answered. */
function uploadProblem(copy: ReturnType<typeof useI18n>['t']['requestForm']['page'], error: unknown) {
  const status = uploadResponse(error)?.getStatus()
  if (status === 401) return copy.reload
  if (status === 413) return copy.tooLarge(formatBytes(PUBLIC_UPLOAD_LIMITS.maxBytes))
  if (status === 415) return copy.unsupported
  if (status === 422) return copy.unreadable
  if (status === 429) return copy.busy
  if (status === 404 || status === 410) return copy.expired
  return copy.uploadFailed
}

function ModelPicker({ measurement, onFile }: { measurement: Measurement; onFile: (file: File) => void }) {
  const { t, locale } = useI18n()
  const copy = t.requestForm.page
  // Refused files still go to onFile, which tells the visitor why it cannot take them.
  const dropzone = useDropzone({
    multiple: false,
    noClick: true,
    noKeyboard: true,
    accept: isIOS() ? undefined : MODEL_FILE_TYPES,
    onDrop: (accepted, rejected) => {
      const file = accepted[0] ?? rejected[0]?.file
      if (file) onFile(file)
    },
  })
  useEffect(() => {
    // A file chosen before the scripts loaded waits in the input, as no handler heard it.
    const file = dropzone.inputRef.current?.files?.[0]
    if (file) onFile(file)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only the first mount can follow hydration.
  }, [])
  const busy = measurement.status === 'uploading' || measurement.status === 'measuring'
  const chosen = busy || measurement.status === 'measured'
  const fileName = measurement.status === 'measured' ? measurement.model.fileName : chosen ? measurement.fileName : undefined
  const size = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)
  return (
    <Field>
      <FieldLabel htmlFor="public-request-model">{copy.model}</FieldLabel>
      <div
        {...dropzone.getRootProps({
          className: `flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-4 ${dropzone.isDragActive ? 'border-primary bg-primary/5' : 'border-input'}`,
        })}
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
          {busy ? <Spinner /> : <FileBox className="size-5" aria-hidden="true" />}
        </span>
        <div className="min-w-36 flex-1">
          {chosen ? (
            <>
              <p className="truncate font-medium">{fileName}</p>
              <p className="text-sm text-muted-foreground tabular-nums">
                {measurement.status === 'uploading'
                  ? copy.uploading(measurement.percent)
                  : measurement.status === 'measuring'
                    ? copy.measuring
                    : measurement.status === 'measured' &&
                      copy.size(
                        size(measurement.model.dimensions.widthMm),
                        size(measurement.model.dimensions.depthMm),
                        size(measurement.model.dimensions.heightMm),
                      )}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{copy.formats}</p>
          )}
        </div>
        <Button type="button" variant={chosen ? 'outline' : 'default'} size="sm" disabled={busy} onClick={dropzone.open}>
          <Upload />
          {chosen ? copy.replace : copy.choose}
        </Button>
        <input {...dropzone.getInputProps({ id: 'public-request-model' })} />
      </div>
      {measurement.status === 'failed' && <Problem message={measurement.message} />}
    </Field>
  )
}

function Estimate({
  workspaceSlug,
  workspaceName,
  priceNote,
  choices,
}: {
  workspaceSlug: string
  workspaceName: string
  priceNote: string
  choices: PublicQuoteRequest
}) {
  const { t, locale } = useI18n()
  const copy = t.requestForm.page
  const query = useQuery({ ...publicQuoteQuery(workspaceSlug, choices), placeholderData: keepPreviousData })
  if (query.isError)
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{copy.failed}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
            {copy.retry}
          </Button>
        </AlertDescription>
      </Alert>
    )
  if (!query.data)
    return (
      <output className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        {copy.quoting}
      </output>
    )
  if (query.data.status === 'estimating')
    return (
      <output className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="public-quote-slicing">
        <Spinner />
        {copy.slicing}
      </output>
    )
  if (query.data.status === 'rate-limited') return <Problem message={copy.rateLimited(query.data.retryAfterSeconds)} />
  if (query.data.status === 'expired') return <Problem message={copy.expired} />
  const { quote } = query.data
  if (!quote) return <Problem message={copy.noEstimate} />
  const money = (value: number) => formatMoney(value, quote.currency, locale)
  return (
    <section
      aria-label={copy.estimate}
      aria-busy={query.isFetching || undefined}
      className="flex flex-col gap-1 rounded-lg border bg-muted/40 p-4"
    >
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{copy.estimate}</p>
      <p className="font-heading text-3xl font-extrabold tabular-nums" data-testid="public-quote-total">
        {money(quote.total)}
      </p>
      <p className="text-sm text-muted-foreground tabular-nums">{copy.perCopy(money(quote.perCopy))}</p>
      {quote.minimumApplied && <p className="text-sm text-muted-foreground">{copy.minimumApplied(money(quote.total))}</p>}
      {quote.source !== 'geometry' && (
        <p className="text-sm text-muted-foreground" data-testid="public-quote-source" data-source={quote.source}>
          {copy.sources[quote.source]}
        </p>
      )}
      <p className="mt-2 text-sm">{priceNote || copy.defaultNote(workspaceName)}</p>
    </section>
  )
}

function Problem({ message }: { message: string }) {
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}
