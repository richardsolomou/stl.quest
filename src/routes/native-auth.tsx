import { useEffect, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { AuthTicket } from '../client/components/AuthTicket'
import { AuthBrand } from '../client/components/Brand'
import { useI18n } from '../client/i18n'
import { startNativeAuth } from '../client/nativeAuth'
import { SOCIAL_AUTH_PROVIDERS, type SocialAuthProvider } from '../core/auth'
import { isNativeAuthNext, nativeAuthCallback, NATIVE_AUTH_ACTIONS, PKCE_VALUE, type NativeAuthAction } from '../contracts/nativeAuth'

type NativeAuthSearch = {
  action?: NativeAuthAction
  challenge?: string
  complete?: boolean
  error?: string
  next?: string
  provider?: SocialAuthProvider
  requestSignUp?: boolean
}

const flag = (value: unknown) => value === true || value === 'true' || undefined
const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
const destination = (value: unknown) => {
  const next = text(value)
  return next && isNativeAuthNext(next) ? next : undefined
}

/**
 * The page a native shell opens in the system browser, since providers refuse an embedded WebView. It starts the
 * provider's sign-in, and once the provider's callback sends the browser back here, hands the answer to the shell.
 */
export const Route = createFileRoute('/native-auth')({
  validateSearch: (search: Record<string, unknown>): NativeAuthSearch => ({
    action: NATIVE_AUTH_ACTIONS.find((action) => action === search.action),
    challenge: text(search.challenge)?.match(PKCE_VALUE)?.[0],
    complete: flag(search.complete),
    error: text(search.error),
    next: destination(search.next),
    provider: SOCIAL_AUTH_PROVIDERS.find((provider) => provider === search.provider),
    requestSignUp: flag(search.requestSignUp),
  }),
  component: NativeAuthPage,
})

/** The answer the provider's callback left in the fragment, which no server sees, taken out of the address bar. */
function shellAnswer() {
  const answer = new URLSearchParams(window.location.hash.slice(1))
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
  const id = answer.get('id')
  const token = answer.get('token')
  return id && token ? { id, token } : null
}

function NativeAuthPage() {
  const { t } = useI18n()
  const search = Route.useSearch()
  const started = useRef(false)
  const [failed, setFailed] = useState(false)
  const { action, challenge, provider, next = '/' } = search
  const incomplete = !action || !challenge || !provider

  useEffect(() => {
    if (started.current || !action || !challenge || !provider) return
    started.current = true
    const request = { action, challenge, next, provider }
    const run = async () => {
      if (search.complete) {
        const answer = search.error ? { error: search.error } : shellAnswer()
        if (!answer) return setFailed(true)
        window.location.replace(nativeAuthCallback(request, answer))
        return
      }
      const url = await startNativeAuth({ ...request, requestSignUp: search.requestSignUp })
      if (!url) return setFailed(true)
      window.location.assign(url)
    }
    void run().catch(() => setFailed(true))
  }, [action, challenge, next, provider, search.complete, search.error, search.requestSignUp])

  const copy = t.auth.native
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex w-full max-w-[440px] flex-col gap-8">
        <AuthBrand />
        {incomplete || failed ? (
          <AuthTicket title={copy.failed} description={copy.failedDescription} />
        ) : (
          <AuthTicket title={copy.completing} description={copy.completingDescription} />
        )}
      </div>
    </main>
  )
}
