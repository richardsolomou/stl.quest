import type { SignInCapabilities } from '../../core/auth'
import { useI18n } from '../i18n'

/**
 * Says so when a screen has no way to sign in to offer, which the app gets on a deployment with password sign-in off while
 * provider sign-in in the app is off, instead of leaving an empty card.
 */
export function NoSignInMethod({ auth }: { auth: Pick<SignInCapabilities, 'password' | 'socialProviders'> }) {
  const { t } = useI18n()
  if (auth.password || auth.socialProviders.length > 0) return null
  return <p className="text-sm text-muted-foreground">{t.auth.methods.noMethods}</p>
}
