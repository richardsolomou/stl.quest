import { useRef, useState, type CSSProperties } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, FileBox, Upload } from 'lucide-react'
import { useDropzone } from 'react-dropzone'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { MODEL_FILE_TYPES, modelFormat } from '../../core/assetKeys'
import { formatBytes } from '../../core/format'
import { MAX_REQUEST_QUANTITY, MIN_REQUEST_QUANTITY, normalizeRequestQuantity } from '../../core/request'
import {
  accentForeground,
  PUBLIC_FORM_TOKEN_HEADER,
  PUBLIC_UPLOAD_LIMITS,
  PUBLIC_UPLOAD_PATH,
  type PublicModel,
  type PublicQuoteRequest,
} from '../../core/requestForm'
import type { PrintType } from '../../core/types'
import { isIOS } from '../device'
import { printTypeLabel } from '../fleet'
import { useI18n } from '../i18n'
import { publicModelQuery, publicQuoteQuery, type PublicRequestFormView } from '../queries'
import { uploadFile } from '../uploads'
import { AuthTicket } from './AuthTicket'
import { ColourSwatch } from './ColourSwatch'
import { uploadResponse } from './uploadTransport'
import { NumberInput } from './priceCalculator/fields'
import { formatMoney } from './priceCalculator/format'

type Measurement =
  | { status: 'idle' }
  | { status: 'uploading'; fileName: string; percent: number }
  | { status: 'measuring'; fileName: string }
  | { status: 'measured'; uploadId: string; model: PublicModel }
  | { status: 'failed'; message: string }

/** The signed-out estimate form: a model the server measures, the choices the workspace offers, and its price. */
export function PublicRequestForm({ workspaceSlug, form }: { workspaceSlug: string; form: PublicRequestFormView }) {
  const { t } = useI18n()
  const copy = t.requestForm.page
  const [measurement, setMeasurement] = useState<Measurement>({ status: 'idle' })
  const [printType, setPrintType] = useState<PrintType>(form.printTypes[0])
  const materials = form.materials.filter((material) => material.printType === printType)
  const [chosenMaterialId, setMaterialId] = useState<string>()
  const materialId = materials.find(({ id }) => id === chosenMaterialId)?.id ?? materials[0]?.id
  const [quantity, setQuantity] = useState(1)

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

  // The workspace's accent replaces the application's red on the form's buttons, focus rings, and choices.
  const accent = form.accentColor
    ? ({
        '--primary': form.accentColor,
        '--primary-foreground': accentForeground(form.accentColor),
        '--ring': form.accentColor,
      } as CSSProperties)
    : undefined

  return (
    <div style={accent}>
      <AuthTicket
        title={
          <span className="flex items-center gap-3">
            {form.logo && <img src={form.logo} alt="" className="size-10 shrink-0 rounded-[3px] object-contain" />}
            <span className="min-w-0">{copy.title(form.workspaceName)}</span>
          </span>
        }
        description={copy.description(PUBLIC_UPLOAD_LIMITS.ttlMs / 3_600_000)}
      >
        <CardContent className="flex flex-col gap-5">
          <ModelPicker measurement={measurement} onFile={(file) => void measure(file)} />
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
                items={materials.map(({ id, name }) => ({ value: id, label: name }))}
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
          {measurement.status === 'measured' && (
            <Estimate
              workspaceSlug={workspaceSlug}
              workspaceName={form.workspaceName}
              priceNote={form.priceNote}
              choices={{ uploadId: measurement.uploadId, printType, materialId, quantity }}
            />
          )}
        </CardContent>
      </AuthTicket>
    </div>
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
