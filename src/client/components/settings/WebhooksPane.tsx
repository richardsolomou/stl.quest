import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { Webhook } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { errorMessage } from '../../../core/error'
import {
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_EVENT_TYPES,
  webhookNextAttemptAt,
  type WebhookEndpoint,
  type WebhookEventType,
} from '../../../core/webhooks'
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  resendWebhookDelivery,
  sendWebhookTestEvent,
  updateWebhookEndpoint,
} from '../../../server/fns'
import { useI18n } from '../../i18n'
import { webhookDeliveriesQuery, webhookEndpointsQuery, type WebhookDeliveryView } from '../../queries'
import { invalidateQueries } from '../../queryState'
import { REPOSITORY_URL } from '../../sourceCode'
import { useAutosavedDraft } from '../../useAutosave'
import { useWorkspaceSlug } from '../../workspace'
import { ConfirmDialog } from '../ConfirmDialog'
import { CopyableValue } from '../CopyableValue'
import { DialogShell } from '../DialogShell'
import { QueryState } from '../QueryState'
import { SettingNotice, errorNotice } from '../SettingNotice'
import { PageHeader, SettingsPage, SettingsSection } from './SettingsLayout'

const DOCS_URL = `${REPOSITORY_URL}/blob/main/docs/webhooks.md`

/** Where an endpoint posts, as the page names it: host and path, without a query that may carry the receiver's token. */
function endpointName(url: string) {
  const parsed = new URL(url)
  return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
}

export function WebhooksPane() {
  const workspaceSlug = useWorkspaceSlug()
  const query = useQuery(webhookEndpointsQuery(workspaceSlug))
  const copy = useI18n().t.settings.webhooks
  const [adding, setAdding] = useState(false)
  const endpoints = query.data?.endpoints ?? []
  const full = endpoints.length >= MAX_WEBHOOK_ENDPOINTS
  return (
    <SettingsPage>
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          query.data && (
            <Button
              type="button"
              disabled={full}
              title={full ? copy.full(MAX_WEBHOOK_ENDPOINTS) : undefined}
              onClick={() => setAdding(true)}
            >
              {copy.add}
            </Button>
          )
        }
      />
      {!query.data ? (
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SettingsSection title={copy.endpoints.title} description={copy.endpoints.description} layout="stacked">
          <div className="grid gap-4" data-webhook-endpoints>
            {endpoints.length === 0 ? (
              <p className="text-sm text-muted-foreground">{copy.endpoints.empty}</p>
            ) : (
              endpoints.map((endpoint) => <EndpointRow key={endpoint.id} workspaceSlug={workspaceSlug} endpoint={endpoint} />)
            )}
            {full && <p className="text-sm text-muted-foreground">{copy.full(MAX_WEBHOOK_ENDPOINTS)}</p>}
            <a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-sm underline underline-offset-2">
              {copy.docs}
            </a>
          </div>
        </SettingsSection>
      )}
      {adding && query.data && (
        <AddEndpointDialog workspaceSlug={workspaceSlug} publicOnly={query.data.publicOnly} onClose={() => setAdding(false)} />
      )}
    </SettingsPage>
  )
}

/** The events to send, as checkboxes in the contract's order. */
function EventChoices({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string
  value: WebhookEventType[]
  onChange: (events: WebhookEventType[]) => void
}) {
  const copy = useI18n().t.settings.webhooks
  return (
    <FieldSet>
      <FieldLegend variant="label">{copy.eventsLegend}</FieldLegend>
      <div className="grid gap-2 sm:grid-cols-2">
        {WEBHOOK_EVENT_TYPES.map((type) => (
          <Field key={type} orientation="horizontal">
            <Checkbox
              id={`${idPrefix}-${type}`}
              checked={value.includes(type)}
              // An endpoint needs at least one event, so its last ticked box stays ticked.
              disabled={value.length === 1 && value.includes(type)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? WEBHOOK_EVENT_TYPES.filter((event) => event === type || value.includes(event))
                    : value.filter((event) => event !== type),
                )
              }
            />
            <FieldLabel htmlFor={`${idPrefix}-${type}`} className="font-normal">
              {copy.events[type]} <code className="text-xs text-muted-foreground">{type}</code>
            </FieldLabel>
          </Field>
        ))}
      </div>
    </FieldSet>
  )
}

/** One endpoint: its switch, saved when flipped, its events, saved as they change, its test send, and its delivery log. */
function EndpointRow({ workspaceSlug, endpoint }: { workspaceSlug: string; endpoint: WebhookEndpoint }) {
  const { t, locale } = useI18n()
  const copy = t.settings.webhooks
  const id = useId()
  const queryClient = useQueryClient()
  const callUpdate = useServerFn(updateWebhookEndpoint)
  const refresh = () => invalidateQueries(queryClient, 'webhooks')
  // Only the events are a draft. The switch saves on its own from the stored state, so an events edit never sends a
  // stale `enabled` that would turn back on an endpoint the sweep or another admin switched off meanwhile.
  const { draft, setDraft, bind } = useAutosavedDraft(endpoint.events, {
    valid: (events) => events.length > 0,
    save: async (events) => {
      if (events.join() === endpoint.events.join()) return
      await callUpdate({ data: { workspaceSlug, id: endpoint.id, events } })
      await refresh()
    },
  })
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => callUpdate({ data: { workspaceSlug, id: endpoint.id, enabled } }),
    onSettled: refresh,
    onError: (error) => void toast.error(errorMessage(error, copy.error)),
  })
  const [showDeliveries, setShowDeliveries] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const test = useMutation({
    mutationFn: useServerFn(sendWebhookTestEvent),
    onSuccess: () => {
      toast.success(copy.testQueued)
      setShowDeliveries(true)
      return refresh()
    },
    onError: (error) => void toast.error(errorMessage(error, copy.error)),
  })
  const remove = useMutation({ mutationFn: useServerFn(deleteWebhookEndpoint), onSuccess: refresh })
  const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const name = endpointName(endpoint.url)
  const status = endpoint.switchedOffAt
    ? { label: copy.status.switchedOff, variant: 'destructive' as const }
    : !endpoint.enabled
      ? { label: copy.status.off, variant: 'secondary' as const }
      : endpoint.failingSince
        ? { label: copy.status.failing, variant: 'outline' as const }
        : { label: copy.status.on, variant: 'success' as const }
  const detail = endpoint.switchedOffAt
    ? copy.detail.switchedOff(when.format(endpoint.switchedOffAt))
    : endpoint.failingSince && endpoint.enabled
      ? copy.detail.failing(when.format(endpoint.failingSince))
      : copy.detail.events(endpoint.events.length)
  return (
    <section
      aria-label={name}
      className="grid gap-4 not-first:border-t not-first:border-border not-first:pt-4"
      data-webhook-endpoint
      {...bind}
    >
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
          <Webhook className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium [overflow-wrap:anywhere]" title={endpoint.url}>
              {name}
            </span>
            <Badge variant={status.variant}>{status.label}</Badge>
          </div>
          <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{detail}</p>
        </div>
        <Switch
          id={`${id}-enabled`}
          aria-label={copy.enabled(name)}
          checked={toggle.isPending ? toggle.variables : endpoint.enabled}
          disabled={toggle.isPending}
          onCheckedChange={(enabled) => toggle.mutate(enabled)}
        />
      </div>
      <EventChoices idPrefix={id} value={draft} onChange={setDraft} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!endpoint.enabled || test.isPending}
          onClick={() => test.mutate({ data: { workspaceSlug, id: endpoint.id } })}
        >
          {test.isPending && <Spinner />} {copy.sendTest}
        </Button>
        <Button type="button" variant="outline" size="sm" aria-expanded={showDeliveries} onClick={() => setShowDeliveries(!showDeliveries)}>
          {showDeliveries ? copy.hideDeliveries : copy.showDeliveries}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="ml-auto text-destructive" onClick={() => setConfirmingDelete(true)}>
          {copy.remove}
        </Button>
      </div>
      {showDeliveries && <DeliveryLog workspaceSlug={workspaceSlug} endpointId={endpoint.id} endpointEnabled={endpoint.enabled} />}
      <ConfirmDialog
        open={confirmingDelete}
        title={copy.removeConfirm.title}
        description={copy.removeConfirm.description}
        confirmLabel={copy.removeConfirm.confirm}
        destructive
        pending={remove.isPending}
        problem={remove.error ? { title: copy.error, hint: errorMessage(remove.error, '') } : undefined}
        onConfirm={() => remove.mutate({ data: { workspaceSlug, id: endpoint.id } }, { onSuccess: () => setConfirmingDelete(false) })}
        onCancel={() => setConfirmingDelete(false)}
      />
    </section>
  )
}

/** The endpoint's deliveries of the last 30 days, with Resend on each that failed. */
function DeliveryLog({
  workspaceSlug,
  endpointId,
  endpointEnabled,
}: {
  workspaceSlug: string
  endpointId: string
  endpointEnabled: boolean
}) {
  const { t, locale } = useI18n()
  const copy = t.settings.webhooks.deliveries
  const query = useQuery(webhookDeliveriesQuery(workspaceSlug, endpointId, endpointEnabled))
  const queryClient = useQueryClient()
  const resend = useMutation({
    mutationFn: useServerFn(resendWebhookDelivery),
    onSuccess: () => invalidateQueries(queryClient, 'webhooks'),
  })
  const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' })
  return (
    <div className="grid gap-2 border-t pt-4" data-webhook-deliveries>
      <div>
        <p className="text-sm font-medium">{copy.title}</p>
        <p className="text-sm text-muted-foreground">{copy.description}</p>
      </div>
      {!query.data ? (
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.title}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      ) : (
        <ul className="grid divide-y">
          {query.data.map((delivery) => (
            <DeliveryItem
              key={delivery.id}
              delivery={delivery}
              nextAttemptAt={webhookNextAttemptAt(delivery, endpointEnabled, Date.now())}
              when={when}
              resending={resend.isPending && resend.variables?.data.id === delivery.id}
              onResend={() => resend.mutate({ data: { workspaceSlug, id: delivery.id } })}
            />
          ))}
        </ul>
      )}
      {resend.error && <SettingNotice notice={errorNotice(copy.error, '', resend.error)} />}
    </div>
  )
}

function DeliveryItem({
  delivery,
  nextAttemptAt,
  when,
  resending,
  onResend,
}: {
  delivery: WebhookDeliveryView
  nextAttemptAt: number | undefined
  when: Intl.DateTimeFormat
  resending: boolean
  onResend: () => void
}) {
  const { t } = useI18n()
  const copy = t.settings.webhooks.deliveries
  const event = t.settings.webhooks.events[delivery.type]
  const outcome =
    delivery.responseStatus !== undefined
      ? copy.response(delivery.responseStatus)
      : delivery.error
        ? (copy.errors[delivery.error] ?? delivery.error)
        : undefined
  const facts = [
    when.format(delivery.createdAt),
    outcome,
    delivery.durationMs !== undefined && delivery.attempts > 0 ? copy.duration(delivery.durationMs) : undefined,
    copy.attempts(delivery.attempts),
    nextAttemptAt !== undefined ? copy.next(when.format(nextAttemptAt)) : undefined,
  ].filter(Boolean)
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0" data-webhook-delivery={delivery.status}>
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{event}</span>
          <Badge variant={delivery.status === 'succeeded' ? 'success' : delivery.status === 'failed' ? 'destructive' : 'outline'}>
            {copy.status[delivery.status]}
          </Badge>
        </p>
        <p className="font-mono text-xs text-muted-foreground">{facts.join(' · ')}</p>
      </div>
      {delivery.status === 'failed' && (
        <Button type="button" variant="outline" size="sm" disabled={resending} aria-label={copy.resendLabel(event)} onClick={onResend}>
          {resending && <Spinner />} {copy.resend}
        </Button>
      )}
    </li>
  )
}

/** Asks where to post and which events, then shows the new endpoint's signing secret this once. */
function AddEndpointDialog({ workspaceSlug, publicOnly, onClose }: { workspaceSlug: string; publicOnly: boolean; onClose: () => void }) {
  const copy = useI18n().t.settings.webhooks
  const id = useId()
  const queryClient = useQueryClient()
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<WebhookEventType[]>([...WEBHOOK_EVENT_TYPES])
  const create = useMutation({
    mutationFn: useServerFn(createWebhookEndpoint),
    onSuccess: () => invalidateQueries(queryClient, 'webhooks'),
  })
  const secret = create.data?.secret
  const submit = (event: FormEvent) => {
    event.preventDefault()
    create.mutate({ data: { workspaceSlug, url, events } })
  }
  return (
    <DialogShell
      onClose={onClose}
      title={copy.create.title}
      description={secret ? undefined : copy.create.description}
      preventClose={create.isPending}
      footer={
        secret ? (
          <Button type="button" onClick={onClose}>
            {copy.create.done}
          </Button>
        ) : (
          <Button type="submit" form={`${id}-form`} disabled={create.isPending || !url.trim() || events.length === 0}>
            {create.isPending && <Spinner />} {copy.create.submit}
          </Button>
        )
      }
    >
      {secret ? (
        <CopyableValue label={copy.create.secret} value={secret} description={copy.create.secretHint} />
      ) : (
        <form id={`${id}-form`} className="grid gap-4" onSubmit={submit}>
          <Field>
            <FieldLabel htmlFor={`${id}-url`}>{copy.create.url}</FieldLabel>
            <Input
              id={`${id}-url`}
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
            <FieldDescription>{copy.create.urlHint(publicOnly)}</FieldDescription>
          </Field>
          <EventChoices idPrefix={id} value={events} onChange={setEvents} />
          {create.error && <SettingNotice notice={errorNotice(copy.create.error, errorMessage(create.error, ''))} />}
        </form>
      )}
    </DialogShell>
  )
}
