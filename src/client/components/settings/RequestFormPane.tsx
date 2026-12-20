import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { CircleAlert, ExternalLink, Info, ShieldCheck, X } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../../../core/priceCalculator'
import {
  embedOrigin,
  embedSnippet,
  PUBLIC_UPLOAD_LIMITS,
  REQUEST_FORM_LIMITS,
  validCaptchaKey,
  validRequestFormSettings,
  type RequestFormSettings,
} from '../../../core/requestForm'
import { errorMessage } from '../../../core/error'
import { Spinner } from '@/components/ui/spinner'
import { removeRequestFormCaptcha, saveRequestFormCaptchaKeys, saveRequestFormSettings } from '../../../server/fns'
import { useI18n } from '../../i18n'
import { priceCalculatorSettingsQuery, requestFormCaptchaQuery, requestFormSettingsQuery } from '../../queries'
import { useAutosavedDraft, type FocusBinding } from '../../useAutosave'
import { useWorkspaceSlug } from '../../workspace'
import { CopyableValue } from '../CopyableValue'
import { QueryState } from '../QueryState'
import { NumberSetting } from '../priceCalculator/fields'
import { currencySymbol } from '../priceCalculator/format'
import { PageHeader, SettingsPage, SettingsSection } from './SettingsLayout'

export function RequestFormPane({ workspaceName }: { workspaceName: string }) {
  const { t } = useI18n()
  const workspaceSlug = useWorkspaceSlug()
  const query = useQuery(requestFormSettingsQuery(workspaceSlug))
  const pricing = useQuery(priceCalculatorSettingsQuery(workspaceSlug))
  const copy = t.requestForm.settings
  return (
    <SettingsPage>
      <PageHeader title={copy.title} description={copy.description} />
      {query.data && !pricing.isPending ? (
        <RequestFormSettingsForm
          workspaceSlug={workspaceSlug}
          workspaceName={workspaceName}
          stored={query.data}
          currency={pricing.data?.settings.currency ?? DEFAULT_PRICE_CALCULATOR_SETTINGS.currency}
        />
      ) : (
        <QueryState
          loading={query.isPending || pricing.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      )}
    </SettingsPage>
  )
}

type StoredRequestForm = { settings: RequestFormSettings; pricingSaved: boolean; url: string }

/** The form's settings as one draft that saves itself; an amount out of range is shown as such and not saved. */
function RequestFormSettingsForm({
  workspaceSlug,
  workspaceName,
  stored,
  currency,
}: {
  workspaceSlug: string
  workspaceName: string
  stored: StoredRequestForm
  currency: typeof DEFAULT_PRICE_CALCULATOR_SETTINGS.currency
}) {
  const { t, locale } = useI18n()
  const copy = t.requestForm.settings
  const callSave = useServerFn(saveRequestFormSettings)
  const queryClient = useQueryClient()
  const { draft, setDraft, bind } = useAutosavedDraft(stored.settings, {
    valid: validRequestFormSettings,
    save: async (value) => {
      const settings = await callSave({ data: { workspaceSlug, ...value } })
      queryClient.setQueryData(requestFormSettingsQuery(workspaceSlug).queryKey, { ...stored, settings })
    },
  })
  const change = (next: Partial<RequestFormSettings>) => setDraft({ ...draft, ...next })
  const live = draft.enabled
  const symbol = currencySymbol(currency, locale)
  return (
    <>
      <SettingsSection {...bind} title={copy.page.title} description={copy.page.description}>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="request-form-enabled">{copy.page.label}</FieldLabel>
            <FieldDescription>{copy.page.help(PUBLIC_UPLOAD_LIMITS.ttlMs / 3_600_000)}</FieldDescription>
          </FieldContent>
          <Switch id="request-form-enabled" checked={draft.enabled} onCheckedChange={(enabled) => change({ enabled })} />
        </Field>
        {live && (
          <div className="flex flex-col gap-2">
            <CopyableValue label={copy.page.link} value={stored.url} />
            <a
              href={stored.url}
              target="_blank"
              rel="noreferrer"
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'self-start')}
            >
              <ExternalLink />
              {copy.page.open}
            </a>
          </div>
        )}
      </SettingsSection>
      <SettingsSection {...bind} title={copy.prices.title} description={copy.prices.description}>
        {!stored.pricingSaved && (
          <Alert>
            <Info />
            <AlertDescription className="flex flex-col items-start gap-1">
              <span>{copy.prices.pricingFirst}</span>
              <Link
                to="/settings/$section"
                params={{ section: 'pricing' }}
                className="font-medium text-foreground underline underline-offset-2"
              >
                {copy.prices.pricingLink}
              </Link>
            </AlertDescription>
          </Alert>
        )}
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="request-form-prices">{copy.prices.label}</FieldLabel>
            <FieldDescription>{copy.prices.help}</FieldDescription>
          </FieldContent>
          <Switch
            id="request-form-prices"
            checked={draft.showPrices}
            disabled={!stored.pricingSaved && !draft.showPrices}
            onCheckedChange={(showPrices) => change({ showPrices })}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberSetting
            id="request-form-minimum"
            label={copy.prices.minimum(symbol)}
            description={copy.prices.minimumHint}
            value={draft.minimumOrderPrice}
            min={REQUEST_FORM_LIMITS.minimumOrderPrice.min}
            max={REQUEST_FORM_LIMITS.minimumOrderPrice.max}
            onChange={(minimumOrderPrice) => change({ minimumOrderPrice })}
          />
          <NumberSetting
            id="request-form-rounding"
            label={copy.prices.rounding(symbol)}
            description={copy.prices.roundingHint}
            value={draft.priceRoundingStep}
            min={REQUEST_FORM_LIMITS.priceRoundingStep.min}
            max={REQUEST_FORM_LIMITS.priceRoundingStep.max}
            onChange={(priceRoundingStep) => change({ priceRoundingStep })}
          />
        </div>
        <Field>
          <FieldLabel htmlFor="request-form-note">{copy.prices.note}</FieldLabel>
          <Input
            id="request-form-note"
            value={draft.priceNote}
            maxLength={REQUEST_FORM_LIMITS.priceNoteLength}
            placeholder={t.requestForm.page.defaultNote(workspaceName)}
            onChange={(event) => change({ priceNote: event.target.value })}
          />
          <FieldDescription>{copy.prices.noteHint}</FieldDescription>
        </Field>
      </SettingsSection>
      <SettingsSection {...bind} title={copy.protection.title} description={copy.protection.description}>
        <NumberSetting
          id="request-form-daily-limit"
          label={copy.protection.dailyLimit}
          description={copy.protection.dailyLimitHint}
          value={draft.dailySubmissionLimit}
          min={REQUEST_FORM_LIMITS.dailySubmissionLimit.min}
          max={REQUEST_FORM_LIMITS.dailySubmissionLimit.max}
          whole
          onChange={(dailySubmissionLimit) => change({ dailySubmissionLimit })}
        />
        <CaptchaKeys workspaceSlug={workspaceSlug} />
      </SettingsSection>
      <EmbedSection
        bind={bind}
        settings={draft}
        onChange={change}
        snippet={live ? embedSnippet(stored.url, copy.embed.frameTitle(workspaceName)) : undefined}
      />
    </>
  )
}

/**
 * The form's Turnstile check: its two keys, saved together with an explicit button since the secret is never shown back,
 * or the site key in use with a way to remove the check.
 */
function CaptchaKeys({ workspaceSlug }: { workspaceSlug: string }) {
  const { t } = useI18n()
  const copy = t.requestForm.settings.protection
  const query = useQuery(requestFormCaptchaQuery(workspaceSlug))
  const queryClient = useQueryClient()
  const callSave = useServerFn(saveRequestFormCaptchaKeys)
  const callRemove = useServerFn(removeRequestFormCaptcha)
  const [siteKey, setSiteKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const set = (value: { siteKey: string } | null) => queryClient.setQueryData(requestFormCaptchaQuery(workspaceSlug).queryKey, value)

  const save = async () => {
    if (!validCaptchaKey(siteKey.trim()) || !validCaptchaKey(secretKey.trim())) return setInvalid(true)
    setBusy(true)
    setProblem(undefined)
    try {
      set(await callSave({ data: { workspaceSlug, siteKey: siteKey.trim(), secretKey: secretKey.trim() } }))
      setSiteKey('')
      setSecretKey('')
    } catch (error) {
      setProblem(errorMessage(error, copy.saveFailed))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      await callRemove({ data: { workspaceSlug } })
      set(null)
    } catch (error) {
      setProblem(errorMessage(error, copy.removeFailed))
    } finally {
      setBusy(false)
    }
  }

  if (query.isPending) return <Spinner />
  return (
    <Field>
      {query.data ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full text-sm font-medium">{copy.captcha}</p>
          <ShieldCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1 text-sm">
            {copy.captchaOn} <code className="text-xs break-all">{query.data.siteKey}</code>
          </span>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void remove()}>
            {copy.remove}
          </Button>
        </div>
      ) : (
        <>
          <FieldLabel htmlFor="request-form-site-key">{copy.captcha}</FieldLabel>
          <FieldDescription>{copy.captchaHint}</FieldDescription>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              id="request-form-site-key"
              aria-label={copy.siteKey}
              placeholder={copy.siteKey}
              autoComplete="off"
              spellCheck={false}
              value={siteKey}
              aria-invalid={invalid || undefined}
              onChange={(event) => {
                setSiteKey(event.target.value)
                setInvalid(false)
              }}
            />
            <Input
              id="request-form-secret-key"
              type="password"
              aria-label={copy.secretKey}
              placeholder={copy.secretKey}
              autoComplete="off"
              spellCheck={false}
              value={secretKey}
              aria-invalid={invalid || undefined}
              onChange={(event) => {
                setSecretKey(event.target.value)
                setInvalid(false)
              }}
            />
          </div>
          {invalid && <FieldError>{copy.invalidKey}</FieldError>}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={busy || !siteKey.trim() || !secretKey.trim()}
            onClick={() => void save()}
          >
            {busy && <Spinner />}
            {busy ? copy.saving : copy.save}
          </Button>
        </>
      )}
      {problem && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
    </Field>
  )
}

/** The form's accent colour, the sites that may frame it, and, once the page is live, the code that frames it. */
function EmbedSection({
  bind,
  settings,
  onChange,
  snippet,
}: {
  bind: FocusBinding
  settings: RequestFormSettings
  onChange: (next: Partial<RequestFormSettings>) => void
  snippet: string | undefined
}) {
  const { t } = useI18n()
  const copy = t.requestForm.settings.embed
  const [site, setSite] = useState('')
  const [problem, setProblem] = useState<string>()
  // A colour input always shows a colour, so with no accent of its own it shows the theme's.
  const [themeAccent, setThemeAccent] = useState('#000000')
  useEffect(() => setThemeAccent(getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#000000'), [])
  const origins = settings.embedOrigins

  const add = () => {
    const origin = embedOrigin(site)
    if (!origin) return setProblem(copy.invalidSite)
    if (origins.includes(origin)) return setProblem(copy.duplicateSite)
    if (origins.length >= REQUEST_FORM_LIMITS.embedOrigins) return setProblem(copy.tooManySites(REQUEST_FORM_LIMITS.embedOrigins))
    onChange({ embedOrigins: [...origins, origin] })
    setSite('')
    setProblem(undefined)
  }

  return (
    <SettingsSection {...bind} title={copy.title} description={copy.description}>
      <Field>
        <FieldLabel htmlFor="request-form-accent">{copy.accent}</FieldLabel>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="request-form-accent"
            type="color"
            className="h-8 w-10 shrink-0 cursor-pointer rounded-md border bg-field p-1"
            value={settings.accentColor || themeAccent}
            onChange={(event) => onChange({ accentColor: event.target.value })}
          />
          <code className="text-sm">{(settings.accentColor || themeAccent).toUpperCase()}</code>
          {settings.accentColor && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ accentColor: '' })}>
              {copy.accentReset}
            </Button>
          )}
        </div>
        <FieldDescription>{copy.accentHint}</FieldDescription>
      </Field>
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor="request-form-site">{copy.sites}</FieldLabel>
        {origins.length > 0 && (
          // The sites already allowed stay in the normal colour while the address being typed is invalid.
          <ul className="flex flex-col gap-1.5 text-foreground">
            {origins.map((origin) => (
              <li key={origin} className="flex min-w-0 items-center justify-between gap-2 rounded-md border bg-field py-1 pr-1 pl-3">
                <span className="min-w-0 text-sm break-all">{origin}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={copy.remove(origin)}
                  onClick={() => onChange({ embedOrigins: origins.filter((other) => other !== origin) })}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex min-w-0 gap-2">
          <Input
            id="request-form-site"
            aria-label={copy.site}
            value={site}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder={copy.sitePlaceholder}
            aria-invalid={problem ? true : undefined}
            onChange={(event) => {
              setSite(event.target.value)
              setProblem(undefined)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              add()
            }}
          />
          <Button type="button" variant="outline" onClick={add} disabled={!site.trim()}>
            {copy.add}
          </Button>
        </div>
        {problem ? <FieldError>{problem}</FieldError> : <FieldDescription>{copy.sitesHint}</FieldDescription>}
      </Field>
      {snippet &&
        (origins.length > 0 ? (
          <CopyableValue label={copy.snippet} value={snippet} description={copy.snippetHint} />
        ) : (
          <Alert>
            <Info />
            <AlertDescription>{copy.needsSite}</AlertDescription>
          </Alert>
        ))}
    </SettingsSection>
  )
}
