import { useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '../i18n'
import { StoreBadges } from './StoreBadges'

export const APP_STRIP_DISMISSED_KEY = 'stlquest:app-strip-dismissed'

const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

const dismissed = () => localStorage.getItem(APP_STRIP_DISMISSED_KEY) === 'true'

function dismiss() {
  localStorage.setItem(APP_STRIP_DISMISSED_KEY, 'true')
  for (const listener of listeners) listener()
}

/**
 * A strip above the board offering the phone apps, on the hosted service in a browser. Someone who has no use for it
 * says so once, and this browser stops showing it. The server renders nothing, so a dismissed strip never flashes.
 */
export function AppStrip() {
  const { t } = useI18n()
  const copy = t.common.mobileApps
  const hidden = useSyncExternalStore(subscribe, dismissed, () => true)
  if (hidden) return null
  return (
    <aside
      aria-labelledby="app-strip-text"
      className="mx-3 mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card px-3 py-2"
    >
      <p id="app-strip-text" className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
        {copy.stripText}
      </p>
      <StoreBadges location="board" />
      <Button variant="ghost" size="sm" onClick={dismiss}>
        <X aria-hidden="true" />
        {copy.notNow}
      </Button>
    </aside>
  )
}
