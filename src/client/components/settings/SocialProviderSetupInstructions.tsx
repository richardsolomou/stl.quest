import { ExternalLink } from 'lucide-react'
import type { SocialAuthProvider } from '../../../core/auth'
import { SOCIAL_PROVIDER_SETTINGS, type SocialProviderSetupValue } from '../../socialProviderSettings'
import { CopyableValue } from '../CopyableValue'
import { useI18n } from '../../i18n'
import { appPath } from '../../../basePath'

export function SocialProviderSetupInstructions({
  provider,
  origin,
  callbackUrl,
}: {
  provider: SocialAuthProvider
  origin: string
  callbackUrl: string
}) {
  const settings = SOCIAL_PROVIDER_SETTINGS[provider]
  const setupValues: readonly SocialProviderSetupValue[] = settings.setupValues
  const { t } = useI18n()
  const copy = t.settings.socialProviders
  const text = copy[provider]
  return (
    <section aria-label={copy.instructionsLabel(settings.name)} className="space-y-3 text-sm text-muted-foreground">
      {'consoleUrl' in settings && (
        <a
          className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-3"
          href={settings.consoleUrl}
          target="_blank"
          rel="noreferrer"
        >
          {copy.openConsole(text.consoleName)}
          <ExternalLink className="size-3.5" />
        </a>
      )}
      <ol className="list-decimal space-y-1 pl-5">
        {text.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {setupValues.includes('origin') && <CopyableValue label={copy.originLabel} value={origin} />}
      {setupValues.includes('domain') && <CopyableValue label={copy.domainLabel} value={new URL(origin).hostname} />}
      <CopyableValue label={copy.callbackLabel} value={callbackUrl} />
      {setupValues.includes('notifications') && (
        <CopyableValue label={copy.notificationsLabel} value={`${origin}${appPath('/api/apple-notifications')}`} />
      )}
    </section>
  )
}
