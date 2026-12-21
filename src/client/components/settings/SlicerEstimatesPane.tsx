import { Fragment, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { Link } from '@tanstack/react-router'
import { ChevronRight, FileJson, Plus, Search, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import type { ErrorSpread, EstimateError } from '../../../core/estimateCalibration'
import { activeItems } from '../../../core/inventory'
import {
  MAX_QUOTING_PRESET_NAME_LENGTH,
  MAX_QUOTING_PROFILE_BYTES,
  QUOTING_PROFILE_KINDS,
  quotingPresetShadowedBy,
  quotingProfileName,
  readQuotingProfile,
  type QuotingPreset,
  type QuotingProfileKind,
} from '../../../core/quotingPresets'
import { WORKER_SEEN_WINDOW_MS, workerConnected, type EstimateFailureCode, type PresetEstimateReport } from '../../../core/slicerEstimates'
import { MIN_PUBLIC_QUOTE_PRINTS, SLICER_QUOTE_WAIT_MS, type PublicQuoteGate } from '../../../core/slicerQuotes'
import { saveSlicerQuoteSettings } from '../../../server/fns'
import type { Locale } from '../../../core/i18n/locales'
import type { PrinterProfile } from '../../../core/types'
import { useI18n } from '../../i18n'
import { createId } from '../../id'
import { useInventory } from '../../inventory'
import { matchesListSearch, showsListSearch } from '../../listSearch'
import { printersQuery, quotingPresetsQuery, slicerEstimateReportQuery, slicerWorkerTokensQuery } from '../../queries'
import { useAutosave, useAutosavedDraft } from '../../useAutosave'
import { useNow } from '../../useNow'
import { useWorkspaceSlug } from '../../workspace'
import { AutosaveStatus } from '../AutosaveStatus'
import { DialogShell } from '../DialogShell'
import { QueryState } from '../QueryState'
import { formatNumber } from '../priceCalculator/format'
import { ArchivedInventory } from './ArchivedInventory'
import { PageHeader, SettingsPage, SettingsSection } from './SettingsLayout'

/**
 * Slicer estimates: the slicer workers that connect with a Slicer worker token, and the quoting presets they estimate
 * with, each with what it estimated and how far that lands from recorded plates. Tokens are made in Settings → API.
 */
export function SlicerEstimatesPane() {
  const workspaceSlug = useWorkspaceSlug()
  const copy = useI18n().t.settings.slicerEstimates
  const query = useQuery(quotingPresetsQuery(workspaceSlug))
  const [editing, setEditing] = useState<QuotingPreset | null>(null)
  const presets = query.data?.quotingPresets
  return (
    <SettingsPage>
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <Button type="button" size="sm" disabled={!presets} onClick={() => setEditing(newPreset())}>
            <Plus /> {copy.add}
          </Button>
        }
      />
      <WorkerSection />
      {presets && <QuotesSection presets={presets} />}
      {presets ? (
        <PresetsSection presets={presets} editing={editing} onEdit={setEditing} />
      ) : (
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      )}
    </SettingsPage>
  )
}

function newPreset(): QuotingPreset {
  return { id: createId(), name: '', engine: 'orcaslicer', profiles: { machine: '', process: '', filament: '' }, digest: '' }
}

/** Each Slicer worker token, whether its worker is connected, and when it last called; tokens are made in Settings → API. */
function WorkerSection() {
  const { t, locale } = useI18n()
  const copy = t.settings.slicerEstimates.worker
  const tokenQuery = useQuery(slicerWorkerTokensQuery(useWorkspaceSlug()))
  const tokens = tokenQuery.data?.tokens.filter(({ scope }) => scope === 'estimate')
  const now = useNow()
  return (
    <SettingsSection title={copy.title} description={copy.description(Math.round(WORKER_SEEN_WINDOW_MS / 60_000))}>
      <div className="grid gap-3" data-slicer-workers>
        {tokens?.length ? (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {tokens.map((token) => {
              const connected = now !== undefined && workerConnected(token.lastUsedAt, now)
              return (
                <li key={token.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium [overflow-wrap:anywhere]">{token.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {token.lastUsedAt === undefined
                        ? copy.neverSeen
                        : now !== undefined && copy.lastSeen(timeAgo(token.lastUsedAt, now, locale))}
                    </span>
                  </span>
                  <Badge variant={connected ? 'success' : 'outline'}>{connected ? copy.connected : copy.notConnected}</Badge>
                </li>
              )
            })}
          </ul>
        ) : tokens ? (
          <p className="text-sm text-muted-foreground">{copy.empty}</p>
        ) : (
          tokenQuery.isError && (
            <QueryState
              loading={false}
              error={tokenQuery.error}
              loadingLabel={copy.title}
              errorTitle={copy.loadError}
              onRetry={() => void tokenQuery.refetch()}
            />
          )
        )}
        <Link
          to="/settings/$section"
          params={{ section: 'api' }}
          className="text-sm font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:decoration-foreground"
        >
          {tokens?.length || tokenQuery.isError ? copy.manageTokens : copy.createToken}
        </Link>
      </div>
    </SettingsSection>
  )
}

/**
 * The opt-in that prices public quotes from the worker's estimates, and whether the preset the form estimates with may
 * price them yet: why not, or how far off it lands beside the geometry estimate.
 */
function QuotesSection({ presets }: { presets: QuotingPreset[] }) {
  const { t, locale } = useI18n()
  const copy = t.settings.slicerEstimates.quotes
  const workspaceSlug = useWorkspaceSlug()
  const queryClient = useQueryClient()
  const callSave = useServerFn(saveSlicerQuoteSettings)
  const report = useQuery(slicerEstimateReportQuery(workspaceSlug)).data
  const reportKey = slicerEstimateReportQuery(workspaceSlug).queryKey
  const { draft, setDraft, bind } = useAutosavedDraft(
    { enabled: report?.quotes.enabled ?? false },
    {
      save: async (value) => {
        const saved = await callSave({ data: { workspaceSlug, ...value } })
        queryClient.setQueryData(reportKey, (current) => current && { ...current, quotes: { ...current.quotes, ...saved } })
      },
    },
  )
  if (!report) return null
  const { gate } = report.quotes
  const preset = 'presetId' in gate ? presets.find(({ id }) => id === gate.presetId) : undefined
  const accuracy = preset && report.presets.find(({ presetId }) => presetId === preset.id)?.accuracy
  return (
    <SettingsSection {...bind} title={copy.title} description={copy.description(Math.round(SLICER_QUOTE_WAIT_MS / 1000))}>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="slicer-quotes">{copy.toggle}</FieldLabel>
          <FieldDescription data-testid="slicer-quotes-gate" data-gate={gate.status}>
            {gateLine(copy, gate, preset?.name ?? '', draft.enabled)}
          </FieldDescription>
        </FieldContent>
        <Switch id="slicer-quotes" checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ enabled })} />
      </Field>
      {accuracy && <AccuracyTable accuracy={accuracy} locale={locale} />}
    </SettingsSection>
  )
}

function gateLine(
  copy: ReturnType<typeof useI18n>['t']['settings']['slicerEstimates']['quotes'],
  gate: PublicQuoteGate,
  preset: string,
  enabled: boolean,
) {
  if (gate.status === 'no_preset') return copy.noPreset
  if (gate.status === 'few_prints') return copy.fewPrints(preset, gate.prints, MIN_PUBLIC_QUOTE_PRINTS)
  if (gate.status === 'less_accurate') return copy.lessAccurate(preset, copy.measures[gate.measure])
  if (gate.status === 'no_comparison') return copy.noComparison(preset, copy.measures[gate.measure])
  return enabled ? copy.ready(preset) : copy.readyOff(preset)
}

/** How long ago `timestamp` was, in the largest whole unit that fits. */
function timeAgo(timestamp: number, now: number, locale: Locale) {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const minutes = Math.max(0, Math.round((now - timestamp) / 60_000))
  if (minutes < 60) return format.format(-minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours < 24) return format.format(-hours, 'hour')
  return format.format(-Math.round(hours / 24), 'day')
}

function PresetsSection({
  presets,
  editing,
  onEdit,
}: {
  presets: QuotingPreset[]
  editing: QuotingPreset | null
  onEdit: (preset: QuotingPreset | null) => void
}) {
  const { t } = useI18n()
  const copy = t.settings.slicerEstimates
  const workspaceSlug = useWorkspaceSlug()
  const printers = useQuery(printersQuery(workspaceSlug)).data?.profiles ?? []
  const reportQuery = useQuery(slicerEstimateReportQuery(workspaceSlug))
  const reports = reportQuery.data?.presets ?? []
  const { mutation, save, setArchived, remove } = useInventory('quotingPresets')
  const [search, setSearch] = useState('')
  const active = activeItems(presets)
  const failed = () => void toast.error(copy.notSaved)
  const printerLine = (preset: QuotingPreset) => {
    if (preset.printerId === undefined) return copy.presets.forAnyPrinter
    const printer = printers.find(({ id }) => id === preset.printerId)
    return printer ? copy.presets.forPrinter(printer.name) : copy.presets.removedPrinter
  }
  const found = active.filter((preset) => matchesListSearch(search, [preset.name, printerLine(preset)]))
  const archive = (preset: QuotingPreset) => {
    onEdit(null)
    setArchived(preset.id, true).then(
      () =>
        toast(copy.archivedItem(preset.name), {
          action: { label: copy.undo, onClick: () => void setArchived(preset.id, false).catch(failed) },
        }),
      failed,
    )
  }
  return (
    <>
      <SettingsSection
        layout="stacked"
        title={active.length ? `${copy.presets.title} · ${active.length}` : copy.presets.title}
        description={copy.presets.description}
      >
        {showsListSearch(active.length) && (
          <InputGroup className="max-w-sm bg-field">
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={copy.presets.search}
              placeholder={copy.presets.search}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </InputGroup>
        )}
        {reportQuery.isError && active.length > 0 && (
          <QueryState
            loading={false}
            error={reportQuery.error}
            loadingLabel={copy.presets.title}
            errorTitle={copy.presets.reportError}
            onRetry={() => void reportQuery.refetch()}
          />
        )}
        {search.trim() !== '' && found.length === 0 && (
          <p className="text-sm text-muted-foreground">{copy.presets.noMatches(search.trim())}</p>
        )}
        {active.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy.presets.empty}</p>
        ) : (
          found.length > 0 && (
            <ul className="divide-y overflow-hidden rounded-lg border bg-card" data-quoting-presets>
              {found.map((preset) => (
                <li key={preset.id}>
                  <PresetRow
                    preset={preset}
                    printerLine={printerLine(preset)}
                    shadowedBy={quotingPresetShadowedBy(preset, presets)}
                    report={reports.find(({ presetId }) => presetId === preset.id)}
                    onOpen={() => onEdit(preset)}
                  />
                </li>
              ))}
            </ul>
          )
        )}
      </SettingsSection>
      <ArchivedInventory
        kind="quotingPresets"
        title={copy.archived.title}
        description={copy.archived.description}
        restoreLabel={copy.archived.restore}
        items={presets
          .filter((preset) => preset.archived)
          .map((preset) => ({ id: preset.id, name: preset.name, detail: printerLine(preset) }))}
        pending={mutation.isPending}
        onRestore={(id) => void setArchived(id, false).catch(failed)}
        onDelete={remove}
      />
      {editing && (
        <PresetDialog
          key={editing.id}
          preset={editing}
          isNew={!presets.some(({ id }) => id === editing.id)}
          printers={printers}
          report={reports.find(({ presetId }) => presetId === editing.id)}
          onSave={save}
          onArchive={() => archive(editing)}
          onClose={() => onEdit(null)}
        />
      )}
    </>
  )
}

function PresetRow({
  preset,
  printerLine,
  shadowedBy,
  report,
  onOpen,
}: {
  preset: QuotingPreset
  printerLine: string
  shadowedBy?: QuotingPreset
  report?: PresetEstimateReport
  onOpen: () => void
}) {
  const { t, locale } = useI18n()
  const copy = t.settings.slicerEstimates.presets
  const failures = report ? failureTotal(report) : 0
  const { minutes, material } = report?.accuracy.slicer ?? {}
  const figures = [
    report && copy.estimated(report.estimated),
    failures > 0 && copy.failed(failures),
    minutes && copy.timeError(percent(minutes.median, locale)),
    material && copy.materialError(percent(material.median, locale)),
  ].filter((figure): figure is string => Boolean(figure))
  return (
    <button
      type="button"
      aria-label={copy.edit(preset.name)}
      className="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset"
      onClick={onOpen}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <SlidersHorizontal aria-hidden="true" className="size-5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
        <span className="min-w-0 flex-[1_1_12rem]">
          <span className="block font-medium [overflow-wrap:anywhere]">{preset.name}</span>
          <span className="block text-xs text-muted-foreground">{printerLine}</span>
          {shadowedBy && <span className="block text-xs text-muted-foreground">{copy.shadowed(shadowedBy.name)}</span>}
        </span>
        {figures.length > 0 && <Figures className="sm:text-right" items={figures} />}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  )
}

/** Figures separated by dots, each kept on one line so a narrow row wraps between them rather than inside one. */
function Figures({ items, className }: { items: string[]; className?: string }) {
  return (
    <span className={cn('block font-mono text-xs text-muted-foreground tabular-nums', className)}>
      {items.map((item, index) => (
        <Fragment key={item}>
          {index > 0 && ' · '}
          <span className="whitespace-nowrap">{item}</span>
        </Fragment>
      ))}
    </span>
  )
}

function failureTotal(report: PresetEstimateReport) {
  return Object.values(report.failed).reduce((total, count) => total + (count ?? 0), 0)
}

function percent(fraction: number, locale: Locale) {
  return formatNumber(fraction * 100, locale, 0)
}

type ProfileProblem = 'unreadable' | 'tooLarge'

/**
 * One preset's name, printer, and three exported profiles, saved as they change; a new preset is created once it has a
 * name and all three profiles. An existing one shows what it estimated and how close that came to recorded plates.
 */
function PresetDialog({
  preset,
  isNew,
  printers,
  report,
  onSave,
  onArchive,
  onClose,
}: {
  preset: QuotingPreset
  isNew: boolean
  printers: PrinterProfile[]
  report?: PresetEstimateReport
  onSave: (preset: QuotingPreset) => Promise<void>
  onArchive: () => void
  onClose: () => void
}) {
  const { t, locale } = useI18n()
  const copy = t.settings.slicerEstimates
  const [draft, setDraft] = useState(preset)
  const [problems, setProblems] = useState<Partial<Record<QuotingProfileKind, ProfileProblem>>>({})
  const missing = [...(draft.name.trim() ? [] : (['name'] as const)), ...QUOTING_PROFILE_KINDS.filter((kind) => !draft.profiles[kind])]
  const valid = missing.length === 0
  const autosave = useAutosave({ value: { ...draft, name: draft.name.trim() }, valid, save: onSave })
  const nameField = useRef<HTMLInputElement>(null)
  const [initialFocus] = useState(() => (isNew ? nameField : undefined))
  const close = async () => {
    if (!valid || (await autosave.flush())) onClose()
  }
  // Only filament printers slice; one the preset already names stays listed, so the select never shows it blank.
  const choices = printers.filter((printer) => (printer.printType === 'filament' && !printer.archived) || printer.id === draft.printerId)
  const printerOptions = [
    { value: ANY_PRINTER, label: copy.dialog.anyPrinter },
    ...choices.map((printer) => ({ value: printer.id, label: printer.name })),
  ]
  const needs = new Intl.ListFormat(locale, { type: 'conjunction' }).format(missing.map((field) => copy.dialog.fields[field]))
  const choose = async (kind: QuotingProfileKind, file: File) => {
    const read = readQuotingProfile(await file.text())
    if ('problem' in read) {
      setProblems((current) => ({ ...current, [kind]: read.problem }))
      return
    }
    setProblems((current) => ({ ...current, [kind]: undefined }))
    setDraft((current) => ({ ...current, profiles: { ...current.profiles, [kind]: read.profile } }))
  }
  return (
    <DialogShell
      onClose={() => void close()}
      title={draft.name.trim() || copy.dialog.newTitle}
      status={
        isNew && !valid ? (
          <span className="text-right text-xs text-muted-foreground">{copy.dialog.needs(needs)}</span>
        ) : (
          <AutosaveStatus status={autosave.status} onRetry={() => void autosave.retry()} />
        )
      }
      initialFocus={initialFocus}
      focusDialog={!initialFocus}
      contentClassName="space-y-5"
      footer={
        <>
          {!isNew && (
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive sm:mr-auto"
              onClick={() => void autosave.flush().then((saved) => saved && onArchive())}
            >
              {copy.dialog.archive}
            </Button>
          )}
          <Button type="button" onClick={() => void close()}>
            {t.common.done}
          </Button>
        </>
      }
    >
      <Field data-invalid={(!isNew && !draft.name.trim()) || undefined}>
        <FieldLabel htmlFor="quoting-preset-name">{copy.dialog.name}</FieldLabel>
        <Input
          id="quoting-preset-name"
          ref={nameField}
          value={draft.name}
          maxLength={MAX_QUOTING_PRESET_NAME_LENGTH}
          placeholder={copy.dialog.namePlaceholder}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="quoting-preset-printer">{copy.dialog.printer}</FieldLabel>
        <Select
          items={printerOptions}
          value={draft.printerId ?? ANY_PRINTER}
          onValueChange={(next) => setDraft({ ...draft, printerId: next || undefined })}
        >
          <SelectTrigger className="w-full" id="quoting-preset-printer">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {printerOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>{copy.dialog.printerHint}</FieldDescription>
      </Field>
      <section className="grid gap-2" aria-labelledby="quoting-preset-profiles">
        <h3 id="quoting-preset-profiles" className="text-sm font-medium">
          {copy.dialog.profiles}
        </h3>
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {QUOTING_PROFILE_KINDS.map((kind) => (
            <ProfileRow
              key={kind}
              kind={kind}
              profile={draft.profiles[kind]}
              problem={problems[kind]}
              onChoose={(file) => void choose(kind, file)}
            />
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{copy.dialog.profilesHint}</p>
      </section>
      {!isNew && <PresetResults report={report} />}
    </DialogShell>
  )
}

const ANY_PRINTER = ''

function ProfileRow({
  kind,
  profile,
  problem,
  onChoose,
}: {
  kind: QuotingProfileKind
  profile: string
  problem?: ProfileProblem
  onChoose: (file: File) => void
}) {
  const copy = useI18n().t.settings.slicerEstimates.dialog
  const input = useRef<HTMLInputElement>(null)
  const label = copy.kinds[kind]
  const id = `quoting-preset-${kind}`
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <FileJson aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-[1_1_10rem]">
        <span className="block text-sm font-medium" id={`${id}-label`}>
          {label}
        </span>
        <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid={`${id}-state`}>
          {profile ? (quotingProfileName(profile) ?? copy.loaded) : '–'}
        </span>
        {problem && (
          <FieldError className="text-xs">
            {problem === 'unreadable' ? copy.unreadable : copy.tooLarge(MAX_QUOTING_PROFILE_BYTES / 1024)}
          </FieldError>
        )}
      </span>
      <input
        ref={input}
        id={id}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        tabIndex={-1}
        aria-labelledby={`${id}-label`}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onChoose(file)
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`${profile ? copy.replace : copy.choose}: ${label}`}
        onClick={() => input.current?.click()}
      >
        {profile ? copy.replace : copy.choose}
      </Button>
    </li>
  )
}

/** What an existing preset estimated with its current profiles, why the rest failed, and its error on recorded plates. */
function PresetResults({ report }: { report?: PresetEstimateReport }) {
  const { t, locale } = useI18n()
  const copy = t.settings.slicerEstimates
  if (!report) return null
  const failures = Object.entries(report.failed) as [EstimateFailureCode, number][]
  const estimated = report.estimated + failureTotal(report)
  return (
    <section className="grid gap-3" aria-labelledby="quoting-preset-results">
      <h3 id="quoting-preset-results" className="text-sm font-medium">
        {copy.dialog.results}
      </h3>
      {estimated === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.dialog.noEstimates}</p>
      ) : (
        <Figures
          items={[
            copy.presets.estimated(report.estimated),
            ...failures.map(([code, count]) => `${copy.presets.failed(count)} (${copy.failures[code]})`),
          ]}
        />
      )}
      <AccuracyTable accuracy={report.accuracy} locale={locale} />
    </section>
  )
}

function AccuracyTable({ accuracy, locale }: { accuracy: PresetEstimateReport['accuracy']; locale: Locale }) {
  const copy = useI18n().t.settings.slicerEstimates.accuracy
  if (accuracy.slicer.prints === 0) return <p className="text-sm text-muted-foreground">{copy.empty}</p>
  const spread = (value?: ErrorSpread) => (value ? copy.spread(percent(value.median, locale), percent(value.p90, locale)) : '–')
  const rows: { label: string; value: EstimateError }[] = [
    { label: copy.slicer, value: accuracy.slicer },
    { label: copy.geometry, value: accuracy.geometry },
  ]
  return (
    <div className="grid gap-2" data-testid="quoting-preset-accuracy">
      <p className="text-sm font-medium">{copy.prints(accuracy.slicer.prints)}</p>
      <table className="w-full text-sm">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 pr-3 font-normal">
              <span className="sr-only">{copy.title}</span>
            </th>
            <th scope="col" className="py-1 pr-3 font-normal">
              {copy.time}
            </th>
            <th scope="col" className="py-1 font-normal">
              {copy.material}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, value }) => (
            <tr key={label} className="border-t">
              <th scope="row" className="py-1 pr-3 text-left font-normal">
                {label}
              </th>
              <td className="py-1 pr-3 font-mono text-xs whitespace-nowrap tabular-nums">{spread(value.minutes)}</td>
              <td className="py-1 font-mono text-xs whitespace-nowrap tabular-nums">{spread(value.material)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">{copy.hint}</p>
    </div>
  )
}
