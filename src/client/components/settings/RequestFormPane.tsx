import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { ExternalLink, Info } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../../../core/priceCalculator'
import { REQUEST_FORM_LIMITS, validRequestFormSettings, type RequestFormSettings, PUBLIC_UPLOAD_LIMITS } from '../../../core/requestForm'
import { saveRequestFormSettings } from '../../../server/fns'
import { useI18n } from '../../i18n'
import { priceCalculatorSettingsQuery, requestFormSettingsQuery } from '../../queries'
import { useAutosavedDraft } from '../../useAutosave'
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
  const live = draft.enabled && draft.showPrices && stored.pricingSaved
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
        {draft.enabled && !live && (
          <Alert>
            <Info />
            <AlertDescription>{copy.page.needsPrices}</AlertDescription>
          </Alert>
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
    </>
  )
}
