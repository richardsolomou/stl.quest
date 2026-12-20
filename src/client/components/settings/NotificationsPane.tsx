import type { ReactNode } from 'react'
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { emailLogoDataUrl } from '../../../core/email'
import { stageEmails, stageEmailTemplateKinds, type StageEmailSettings } from '../../../core/stageEmails'
import { saveStageEmails } from '../../../server/fns'
import { emailBrandingQuery, sessionQuery } from '../../queries'
import { useI18n } from '../../i18n'
import { useAutosavedDraft } from '../../useAutosave'
import { useWorkspaceSlug } from '../../workspace'
import { QueryState } from '../QueryState'
import { PageHeader, SettingsPage, SettingsSection } from './SettingsLayout'
import { TemplatesSection } from './EmailTemplates'

/** Which moments email a request's requester, and, with the workspace's own mail server, what each email says. */
export function NotificationsPane({ workspaceName }: { workspaceName: string }) {
  const workspaceSlug = useWorkspaceSlug()
  const query = useQuery(emailBrandingQuery(workspaceSlug))
  const emailConfigured = useSuspenseQuery(sessionQuery()).data.email.workspaceConfigured
  const { t } = useI18n()
  const copy = t.settings.notifications

  if (!query.data) {
    return (
      <SettingsPage>
        <PageHeader title={copy.title} description={copy.description} />
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      </SettingsPage>
    )
  }

  const { logo, smtp, templates, stageEmails: stored } = query.data
  const emailSettings = (
    <Link to="/settings/$section" params={{ section: 'email' }} className="underline underline-offset-2">
      {copy.emailSettings}
    </Link>
  )
  return (
    <SettingsPage>
      <PageHeader title={copy.title} description={copy.description} />
      <StageEmailsSection stored={stored} emailConfigured={emailConfigured} emailSettings={emailSettings} />
      {smtp.configured ? (
        <TemplatesSection
          kinds={stageEmailTemplateKinds}
          templates={templates}
          workspaceName={workspaceName}
          logoSrc={logo ? emailLogoDataUrl(logo) : undefined}
        />
      ) : (
        <SettingsSection title={t.settings.email.templates.title}>
          <p className="text-sm text-muted-foreground">
            {copy.templatesNone} {emailSettings}
          </p>
        </SettingsSection>
      )}
    </SettingsPage>
  )
}

function StageEmailsSection({
  stored,
  emailConfigured,
  emailSettings,
}: {
  stored: StageEmailSettings
  emailConfigured: boolean
  emailSettings: ReactNode
}) {
  const workspaceSlug = useWorkspaceSlug()
  const queryClient = useQueryClient()
  const callSave = useServerFn(saveStageEmails)
  const { t } = useI18n()
  const copy = t.settings.notifications.stages
  const { draft, setDraft, bind } = useAutosavedDraft(stored, {
    save: async (value) => {
      const saved = await callSave({ data: { workspaceSlug, ...value } })
      queryClient.setQueryData(
        emailBrandingQuery(workspaceSlug).queryKey,
        (current) => current && { ...current, stageEmails: saved.stageEmails },
      )
    },
  })
  return (
    <SettingsSection {...bind} title={copy.title} description={copy.description}>
      {!emailConfigured && (
        <p className="text-sm text-muted-foreground">
          {t.settings.notifications.notConfigured} {emailSettings}
        </p>
      )}
      {stageEmails.map(({ id }) => (
        <Field key={id} orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={`stage-email-${id}`}>{copy.kinds[id].name}</FieldLabel>
            <FieldDescription>{copy.kinds[id].description}</FieldDescription>
          </FieldContent>
          <Switch
            id={`stage-email-${id}`}
            checked={draft[id]}
            onCheckedChange={(enabled) => setDraft((current) => ({ ...current, [id]: enabled }))}
          />
        </Field>
      ))}
      <p className="border-t border-border pt-3 text-sm text-muted-foreground">{copy.recipients}</p>
    </SettingsSection>
  )
}
