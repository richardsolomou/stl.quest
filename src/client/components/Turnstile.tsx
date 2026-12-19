import { useEffect, useRef } from 'react'
import { TURNSTILE_SCRIPT_URL } from '../../core/requestForm'

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string
      callback: (token: string) => void
      'expired-callback': () => void
      'error-callback': () => void
    },
  ) => string
  remove: (widgetId: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let script: Promise<TurnstileApi> | undefined

/** Cloudflare's widget script, loaded once per page the first time a form asks for its check. */
function loadTurnstile() {
  script ??= new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile)
    const element = document.createElement('script')
    element.src = TURNSTILE_SCRIPT_URL
    element.async = true
    element.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load')))
    element.onerror = () => reject(new Error('Turnstile did not load'))
    document.head.append(element)
  }).catch((error: unknown) => {
    // The next form to ask tries again, as after a dropped connection.
    script = undefined
    throw error
  })
  return script
}

/**
 * The workspace's Turnstile check. It reports each token it issues, and undefined once one expires or the check fails; a
 * new `round` renders a fresh widget, since the server spends each token once.
 */
export function Turnstile({
  siteKey,
  round,
  onToken,
  onUnavailable,
}: {
  siteKey: string
  round: number
  onToken: (token: string | undefined) => void
  onUnavailable: () => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onToken, onUnavailable })
  callbacks.current = { onToken, onUnavailable }
  useEffect(() => {
    let cancelled = false
    let widgetId: string | undefined
    callbacks.current.onToken(undefined)
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !container.current) return
        widgetId = turnstile.render(container.current, {
          sitekey: siteKey,
          callback: (token) => callbacks.current.onToken(token),
          'expired-callback': () => callbacks.current.onToken(undefined),
          'error-callback': () => callbacks.current.onToken(undefined),
        })
      })
      .catch(() => !cancelled && callbacks.current.onUnavailable())
    return () => {
      cancelled = true
      if (widgetId) window.turnstile?.remove(widgetId)
    }
  }, [siteKey, round])
  return <div ref={container} className="min-h-[65px]" data-testid="request-form-captcha" />
}
