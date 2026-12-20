import { useMutation } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { CircleAlert } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { AuthTicket } from '../client/components/AuthTicket'
import { useI18n } from '../client/i18n'
import { appPath } from '../basePath'
import { unsubscribeApiPath } from '../core/tracking'

/**
 * Where the link in a contact's stage email lands. Opening it changes nothing, since mail scanners open links too; the
 * button posts to the same endpoint a mail client's own unsubscribe button uses.
 */
export const Route = createFileRoute('/unsubscribe/$token')({
  component: UnsubscribePage,
})

function UnsubscribePage() {
  const { token } = Route.useParams()
  const { t } = useI18n()
  const copy = t.tracking.unsubscribe
  const unsubscribe = useMutation({
    mutationFn: async () => {
      const response = await fetch(appPath(unsubscribeApiPath(token)), { method: 'POST' })
      if (response.status === 404) return 'not-found' as const
      if (!response.ok) throw new Error(copy.failed)
      return 'done' as const
    },
  })
  const title = unsubscribe.data === 'done' ? copy.doneTitle : unsubscribe.data === 'not-found' ? copy.notFoundTitle : copy.title
  const description = unsubscribe.data === 'done' ? copy.done : unsubscribe.data === 'not-found' ? copy.notFound : copy.description
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-6">
      <div className="w-full max-w-[420px]">
        <AuthTicket title={title} description={<span role={unsubscribe.data ? 'status' : undefined}>{description}</span>}>
          {!unsubscribe.data && (
            <CardContent className="flex flex-col gap-4">
              {unsubscribe.error && (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertDescription>{copy.failed}</AlertDescription>
                </Alert>
              )}
              <Button type="button" disabled={unsubscribe.isPending} onClick={() => unsubscribe.mutate()}>
                {unsubscribe.isPending && <Spinner />}
                {copy.confirm}
              </Button>
            </CardContent>
          )}
        </AuthTicket>
      </div>
    </main>
  )
}
