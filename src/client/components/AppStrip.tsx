import { useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '../i18n'
import { StoreBadges } from './StoreBadges'

const storageKey = 'stlquest:app-strip-dismissed'
const changeEvent = 'stlquest:app-strip-change'

/** Set by "Not now", so the strip stays gone for this page even where storage is blocked. */
let dismissedInPage = false

function dismissed() {
  if (dismissedInPage) return true
  try {
    return localStorage.getItem(storageKey) === 'true'
  } catch {
    return false
  }
}

function dismiss() {
  dismissedInPage = true
  try {
    localStorage.setItem(storageKey, 'true')
  } catch {
    // Storage is blocked, so the choice cannot outlive this page.
  }
  dispatchEvent(new Event(changeEvent))
}

function subscribe(onChange: () => void) {
  addEventListener(changeEvent, onChange)
  addEventListener('storage', onChange)
  return () => {
    removeEventListener(changeEvent, onChange)
    removeEventListener('storage', onChange)
  }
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
