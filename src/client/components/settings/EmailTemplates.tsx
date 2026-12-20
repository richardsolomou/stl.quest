import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { Messages } from '../../../core/i18n'
import {
  emailTemplateKinds,
  MAX_EMAIL_TEMPLATE_HTML_LENGTH,
  MAX_EMAIL_TEMPLATE_PLACEHOLDERS,
  MAX_EMAIL_TEMPLATE_SUBJECT_LENGTH,
  emailTemplatePlaceholderCount,
  type EmailTemplate,
  type EmailTemplateKind,
  type EmailTemplates,
} from '../../../core/email'
import { defaultEmailTemplate, inviteEmail, stageEmailMessage } from '../../../core/notifications'
import { stageEmails, type StageEmail } from '../../../core/stageEmails'
import { saveEmailTemplate } from '../../../server/fns'
import { emailBrandingQuery } from '../../queries'
import { useWorkspaceSlug } from '../../workspace'
import { SettingsSection } from './SettingsLayout'
import { useI18n } from '../../i18n'
import { useAutosave } from '../../useAutosave'

/** A stage email as a member would get it, for previews; its links lead nowhere. */
export function sampleStageEmail(input: {
  t: Messages
  stage: StageEmail
  workspaceName: string
  logoSrc?: string
  template?: EmailTemplate
}) {
  const sample = input.t.settings.email.sample
  return stageEmailMessage({
    t: input.t.email,
    stage: input.stage,
    workspaceName: input.workspaceName,
    logoSrc: input.logoSrc,
    name: sample.name,
    request: { name: sample.firstPrint, quantity: 2 },
    count: 2,
    trackingUrl: 'about:blank',
    link: 'about:blank',
    template: input.template,
  })
}

/** The template editors for `kinds`, with a picker when there is more than one. */
export function TemplatesSection({
  kinds,
  title,
  templates,
  workspaceName,
  logoSrc,
}: {
  kinds: EmailTemplateKind[]
  title?: string
  templates: EmailTemplates
  workspaceName: string
  logoSrc?: string
}) {
  const [kind, setKind] = useState<EmailTemplateKind>(kinds[0])
  const { t } = useI18n()
  const copy = t.settings.email.templates
  return (
    <SettingsSection title={title ?? copy.title} description={copy.descriptionOwnServer}>
      {kinds.length > 1 && (
        <Field>
          <FieldLabel htmlFor="email-template-kind">{copy.kindLabel}</FieldLabel>
          <Select
            items={kinds.map((option) => ({ value: option, label: copy.kinds[option] }))}
            value={kind}
            onValueChange={(value) => setKind(value as EmailTemplateKind)}
          >
            <SelectTrigger id="email-template-kind" className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {kinds.map((option) => (
                <SelectItem key={option} value={option}>
                  {copy.kinds[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      <TemplateEditor key={kind} kind={kind} saved={templates[kind]} workspaceName={workspaceName} logoSrc={logoSrc} />
    </SettingsSection>
  )
}

/**
 * One email's subject and HTML, saved as they are edited; the standard email is stored as no template, so going back to
 * it and editing it back to the standard text are the same.
 */
function TemplateEditor({
  kind,
  saved,
  workspaceName,
  logoSrc,
}: {
  kind: EmailTemplateKind
  saved?: EmailTemplate
  workspaceName: string
  logoSrc?: string
}) {
  const workspaceSlug = useWorkspaceSlug()
  const queryClient = useQueryClient()
  const callSave = useServerFn(saveEmailTemplate)
  const { t } = useI18n()
  const copy = t.settings.email.templates
  const standard = defaultEmailTemplate(kind, t.email)
  const [draft, setDraft] = useState(saved ?? standard)
  const { subject, html } = draft
  const placeholderCount = emailTemplatePlaceholderCount(draft)
  const tooManyPlaceholders = placeholderCount > MAX_EMAIL_TEMPLATE_PLACEHOLDERS
  const trimmed = { subject: subject.trim(), html: html.trim() }
  const isStandard = trimmed.subject === standard.subject && trimmed.html === standard.html
  const autosave = useAutosave({
    value: trimmed,
    initial: saved ?? standard,
    valid: Boolean(trimmed.subject && trimmed.html) && !tooManyPlaceholders,
    save: async (template) => {
      const standardText = template.subject === standard.subject && template.html === standard.html
      const { templates } = await callSave({ data: { workspaceSlug, kind, template: standardText ? null : template } })
      queryClient.setQueryData(emailBrandingQuery(workspaceSlug).queryKey, (current) => current && { ...current, templates })
    },
  })
  const stage = stageEmails.find(({ template }) => template === kind)?.id
  const preview = stage
    ? sampleStageEmail({ t, stage, workspaceName, logoSrc, template: draft })
    : inviteEmail({ t: t.email, workspaceName, logoSrc, url: 'about:blank', template: draft })
  const placeholders = emailTemplateKinds.find((option) => option.id === kind)!.placeholders
  return (
    <div className="flex flex-col gap-4" onBlur={() => void autosave.flush()}>
      <Field>
        <FieldLabel htmlFor="email-template-subject">{copy.subjectLabel}</FieldLabel>
        <Input
          id="email-template-subject"
          value={subject}
          maxLength={MAX_EMAIL_TEMPLATE_SUBJECT_LENGTH}
          aria-invalid={!trimmed.subject || undefined}
          onChange={(event) => setDraft({ ...draft, subject: event.target.value })}
        />
        {!trimmed.subject && <FieldError>{copy.subjectRequired}</FieldError>}
      </Field>
      <Field>
        <FieldLabel htmlFor="email-template-html">{copy.htmlLabel}</FieldLabel>
        <Textarea
          id="email-template-html"
          value={html}
          maxLength={MAX_EMAIL_TEMPLATE_HTML_LENGTH}
          spellCheck={false}
          aria-invalid={tooManyPlaceholders || !trimmed.html || undefined}
          className="max-h-96 font-mono text-xs [field-sizing:fixed] h-64"
          onChange={(event) => setDraft({ ...draft, html: event.target.value })}
        />
        <FieldDescription>
          {copy.placeholders}
          {placeholders.map((key, index) => (
            <span key={key}>
              {index > 0 && ', '}
              <code className="font-mono text-foreground">{`{{${key}}}`}</code> {copy.placeholderDescriptions[key]}
            </span>
          ))}
          .
        </FieldDescription>
        {tooManyPlaceholders && <FieldError>{copy.tooManyPlaceholders(MAX_EMAIL_TEMPLATE_PLACEHOLDERS, placeholderCount)}</FieldError>}
        {!trimmed.html && <FieldError>{copy.htmlRequired}</FieldError>}
      </Field>
      <Field>
        <iframe
          title={copy.previewTitle}
          sandbox=""
          srcDoc={preview.html}
          className="h-[30rem] w-full rounded-sm border border-border/70 bg-white"
        />
        <FieldDescription>{copy.previewHint}</FieldDescription>
      </Field>
      {!isStandard && (
        <div>
          <Button type="button" variant="ghost" onClick={() => setDraft(standard)}>
            {copy.useStandard}
          </Button>
        </div>
      )}
    </div>
  )
}
