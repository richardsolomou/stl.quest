import { useQuery } from '@tanstack/react-query'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { CardContent } from '@/components/ui/card'
import { AuthTicket } from '../client/components/AuthTicket'
import { CopyCells } from '../client/components/CopyCells'
import { StatusDot } from '../client/components/StatusDot'
import { useI18n } from '../client/i18n'
import { trackedRequestQuery } from '../client/queries'
import { appPath } from '../basePath'
import { statusText } from '../core/i18n'
import { isReadyStatus } from '../core/workflow'
import { isTrackingToken, type TrackedRequest } from '../core/tracking'
import { trackedRequest } from '../server/fns'

export const Route = createFileRoute('/track/$token')({
  loader: async ({ params, context }) => {
    // Only the first load counts as a view; the page's own refreshes go through the query.
    const tracked = isTrackingToken(params.token) ? await trackedRequest({ data: { token: params.token, view: true } }) : null
    if (!tracked) throw notFound()
    context.queryClient.setQueryData(trackedRequestQuery(params.token).queryKey, tracked)
    return { title: `${tracked.name} · ${tracked.workspace.name}` }
  },
  head: ({ loaderData }) => ({ meta: loaderData ? [{ title: loaderData.title }] : [] }),
  component: TrackingPage,
  notFoundComponent: TrackingNotFound,
})

function TrackingPage() {
  const { token } = Route.useParams()
  const { data: tracked } = useQuery(trackedRequestQuery(token))
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-6">
      {tracked ? <Tracked token={token} tracked={tracked} /> : <TrackingNotFound />}
    </main>
  )
}

function Tracked({ token, tracked }: { token: string; tracked: TrackedRequest }) {
  const { t } = useI18n()
  const copy = t.tracking
  const counts = Object.fromEntries(tracked.stages.map(({ id, count }) => [id, count]))
  const allReady = tracked.stages.every(({ id, count }) => isReadyStatus(id) || count === 0)
  return (
    <div className="flex w-full max-w-[480px] flex-col gap-6">
      <header className="flex justify-center">
        {tracked.workspace.hasLogo ? (
          <img
            src={appPath(`/api/track/${encodeURIComponent(token)}/logo`)}
            alt={tracked.workspace.name}
            className="h-auto max-h-12 w-auto max-w-full"
          />
        ) : (
          <p className="font-heading text-2xl font-bold uppercase">{tracked.workspace.name}</p>
        )}
      </header>
      <AuthTicket title={tracked.name} description={copy.copies(tracked.quantity)}>
        <CardContent className="flex flex-col gap-5">
          {tracked.hasCover && (
            <img
              src={appPath(`/api/track/${encodeURIComponent(token)}/cover`)}
              alt=""
              className="aspect-[4/3] w-full rounded-lg border border-ticket-foreground/15 bg-thumb object-contain"
            />
          )}
          <section className="flex flex-col gap-3" aria-labelledby="tracking-stages">
            <h2 id="tracking-stages" className="font-heading text-xs font-bold tracking-[0.015em] uppercase">
              {copy.stagesHeading}
            </h2>
            <CopyCells counts={counts} />
            <ol className="flex flex-col divide-y divide-dashed divide-ticket-foreground/20">
              {tracked.stages.map(({ id, count }) => (
                <li
                  key={id}
                  data-stage-row={id}
                  className={count === 0 ? 'flex items-center gap-2 py-2 text-ticket-muted' : 'flex items-center gap-2 py-2'}
                >
                  <StatusDot status={id} />
                  <span className="flex-1">{statusText(t, 'label', id)}</span>
                  <span className="font-mono tabular-nums">{count}</span>
                </li>
              ))}
            </ol>
          </section>
          {(tracked.archived || allReady) && (
            <output className="block font-medium">{tracked.archived ? copy.archived : copy.allReady}</output>
          )}
        </CardContent>
      </AuthTicket>
      <p className="text-center text-xs text-muted-foreground">{copy.updates}</p>
    </div>
  )
}

function TrackingNotFound() {
  const { t } = useI18n()
  return (
    <div className="mx-auto mt-[15vh] max-w-md p-6 text-center">
      <h1 className="font-heading text-xl font-bold uppercase">{t.tracking.notFoundTitle}</h1>
      <p className="mt-2 text-muted-foreground">{t.tracking.notFound}</p>
    </div>
  )
}
