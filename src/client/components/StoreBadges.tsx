import { usePostHog } from '@posthog/react'
import { useState } from 'react'
import { Check } from 'lucide-react'
import { appPath } from '../../basePath'
import { androidBeta, appStoreUrl, googlePlayUrl } from '../../contracts/appLinks'
import { ButtonLink } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { useI18n } from '../i18n'

/** Where a badge sits, sent with `app_link_opened` so the landing page and the board can be told apart. */
export type StoreBadgeLocation = 'landing_hero' | 'landing_close' | 'board'

type AndroidBeta = NonNullable<typeof androidBeta>

/** The badges' own wording: the images are the stores' English artwork, unaltered, so the names match what they show. */
const APP_STORE_NAME = 'Download on the App Store'
const GOOGLE_PLAY_NAME = 'Get it on Google Play'

/** Apple and Google each ask for this line wherever their badge appears. */
export const STORE_BADGE_CREDITS =
  'Apple and the Apple logo are trademarks of Apple Inc., registered in the U.S. and other countries. App Store is a service mark of Apple Inc. Google Play and the Google Play logo are trademarks of Google LLC.'

const badgeImage = 'block h-10 w-auto'

function AppStoreBadge({ location }: { location: StoreBadgeLocation }) {
  const posthog = usePostHog()
  return (
    <a
      href={appStoreUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="block w-fit rounded-[7px] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      onClick={() => posthog?.capture('app_link_opened', { destination: 'app_store', location })}
    >
      <img src={appPath('/app-badges/app-store.svg')} alt={APP_STORE_NAME} width={120} height={40} className={badgeImage} />
    </a>
  )
}

/**
 * Google Play admits only the testers' group to a closed test, and a store page that says "not found" reads as a broken
 * link, so the badge opens the steps instead. Each step opens in a new tab and moves the dialog on to the next one.
 */
export function GooglePlayBeta({ beta, location }: { beta: AndroidBeta; location: StoreBadgeLocation }) {
  const posthog = usePostHog()
  const { t } = useI18n()
  const copy = t.common.mobileApps
  const [done, setDone] = useState(0)
  const hrefs = [beta.group, beta.optIn, googlePlayUrl]

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) posthog?.capture('app_link_opened', { destination: 'google_play_beta', location })
        else setDone(0)
      }}
    >
      <DialogTrigger
        render={
          <button
            type="button"
            aria-label={GOOGLE_PLAY_NAME}
            className="block w-fit cursor-pointer rounded-[7px] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          />
        }
      >
        <img src={appPath('/app-badges/google-play.png')} alt="" width={134} height={40} className={badgeImage} />
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{copy.betaTitle}</DialogTitle>
          <DialogDescription>{copy.betaDescription}</DialogDescription>
        </DialogHeader>
        <ol className="grid gap-2">
          {copy.betaSteps.map(({ title, text, action }, at) => {
            const state = at < done ? 'done' : at === done ? 'current' : 'next'
            return (
              <li
                key={title}
                data-state={state}
                className="flex flex-wrap items-center gap-3 rounded-md border border-border p-2.5 data-[state=current]:border-foreground/40 data-[state=current]:bg-muted/60"
              >
                <span
                  aria-hidden="true"
                  className="grid size-7 shrink-0 place-items-center rounded-full border border-border font-heading text-sm font-bold text-muted-foreground in-data-[state=current]:border-foreground in-data-[state=current]:text-foreground in-data-[state=done]:text-success"
                >
                  {state === 'done' ? <Check className="size-4" /> : at + 1}
                </span>
                <span className="min-w-0 flex-1 basis-36">
                  <span className="block leading-tight font-semibold">
                    {title}
                    {state === 'done' && <span className="sr-only"> ({copy.betaStepDone})</span>}
                  </span>
                  <span className="block text-muted-foreground">{text}</span>
                </span>
                <ButtonLink
                  size="sm"
                  className="ml-auto"
                  variant={state === 'current' ? 'default' : 'outline'}
                  href={hrefs[at]}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setDone((current) => Math.max(current, at + 1))}
                >
                  {action}
                </ButtonLink>
              </li>
            )
          })}
        </ol>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The App Store badge, and Google Play's once its closed test has a group to join. Callers show them only on the hosted
 * service and outside the app: the apps open stl.quest, and inside one of them there is nothing to install.
 */
export function StoreBadges({
  location,
  beta = androidBeta,
  className,
}: {
  location: StoreBadgeLocation
  beta?: AndroidBeta | null
  className?: string
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-3', className)}>
      <AppStoreBadge location={location} />
      {beta && <GooglePlayBeta beta={beta} location={location} />}
    </div>
  )
}
