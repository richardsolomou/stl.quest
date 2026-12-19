import { useState } from 'react'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { CircleAlert, CircleCheck } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { AuthTicket } from '../client/components/AuthTicket'
import { useI18n } from '../client/i18n'
import { isTrackingToken } from '../core/tracking'
import { confirmPublicRequest, getPublicRequestConfirmation } from '../server/fns'

export const Route = createFileRoute('/confirm/$token')({
  loader: async ({ params }) => {
    const confirmation = isTrackingToken(params.token) ? await getPublicRequestConfirmation({ data: { token: params.token } }) : null
    if (!confirmation) throw notFound()
    return { confirmation }
  },
  head: ({ loaderData }) => ({ meta: loaderData ? [{ title: `${loaderData.confirmation.workspaceName} · STL Quest` }] : [] }),
  component: ConfirmationPage,
  notFoundComponent: ConfirmationNotFound,
})

/**
 * Where a public request's confirmation email leads. Opening the link changes nothing, since mail scanners open links too:
 * the contact confirms with the button.
 */
function ConfirmationPage() {
  const { t } = useI18n()
  const copy = t.requestForm.confirm
  const { token } = Route.useParams()
  const { confirmation } = Route.useLoaderData()
  const callConfirm = useServerFn(confirmPublicRequest)
  const [state, setState] = useState<'idle' | 'confirming' | 'done' | 'gone' | 'failed'>('idle')
  const confirm = async () => {
    setState('confirming')
    try {
      const result = await callConfirm({ data: { token } })
      setState(result.confirmed ? 'done' : 'gone')
    } catch {
      setState('failed')
    }
  }
  if (state === 'gone') return <ConfirmationNotFound />
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-6">
      <div className="w-full max-w-[480px] min-w-0">
        <AuthTicket
          title={state === 'done' ? copy.done : copy.title}
          description={
            state === 'done'
              ? copy.doneDescription(confirmation.workspaceName)
              : copy.description(confirmation.workspaceName, confirmation.requestName)
          }
        >
          <CardContent className="flex flex-col items-start gap-4">
            {state === 'done' ? (
              <CircleCheck className="size-6 text-primary" aria-hidden="true" />
            ) : (
              <>
                {state === 'failed' && (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <AlertDescription>{copy.failed}</AlertDescription>
                  </Alert>
                )}
                <Button type="button" disabled={state === 'confirming'} onClick={() => void confirm()}>
                  {state === 'confirming' && <Spinner />}
                  {state === 'confirming' ? copy.confirming : copy.action}
                </Button>
              </>
            )}
          </CardContent>
        </AuthTicket>
      </div>
    </main>
  )
}

function ConfirmationNotFound() {
  const { t } = useI18n()
  return (
    <div className="mx-auto mt-[15vh] max-w-md p-6 text-center">
      <h1 className="font-heading text-xl font-bold uppercase">{t.requestForm.confirm.notFoundTitle}</h1>
      <p className="mt-2 text-muted-foreground">{t.requestForm.confirm.notFound}</p>
    </div>
  )
}
