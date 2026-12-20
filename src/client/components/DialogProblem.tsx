import { CircleAlert } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { errorMessage, isRequestRefusal } from '../../core/error'

// Failures belong beside the fields that caused them, with what to check above the server's own wording. `hint` applies to
// every failure; `faultHint`, such as checking the connection, only to one on the way to or inside the server, never to a
// refusal the server made on purpose, whose own words already say what to change.
export function DialogProblem({ title, hint, faultHint, error }: { title: string; hint?: string; faultHint?: string; error?: unknown }) {
  if (!error) return null
  const advice = hint ?? (isRequestRefusal(error) ? undefined : faultHint)
  const detail = typeof error === 'string' ? error : errorMessage(error, undefined)
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-1">
        {advice && <span>{advice}</span>}
        {detail && <span className={advice ? 'text-xs break-words opacity-80' : 'break-words'}>{detail}</span>}
      </AlertDescription>
    </Alert>
  )
}
