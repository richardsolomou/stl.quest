import { MutationCache, QueryCache, QueryClient, type Query } from '@tanstack/react-query'
import { posthog } from 'posthog-js'
import { toast } from 'sonner'
import { errorMessage, isRequestRefusal } from '../core/error'
import { messagesFor, resolveLocale, type Messages } from '../core/i18n'

/** One client per browser session and one per server request, so cached data never crosses between users. */
export function createQueryClient() {
  // Realtime invalidation refetches every active query, so data is stale at once rather than for a fixed window.
  return new QueryClient({
    defaultOptions: { queries: { staleTime: 0 } },
    queryCache: new QueryCache({ onError: reportQueryFailure, onSuccess: (_data, query) => void failing.delete(query) }),
    mutationCache: new MutationCache({
      onError: (error) => toast.error(mutationErrorMessage(error, documentMessages())),
    }),
  })
}

type FailedQuery = Pick<Query<unknown, unknown>, 'queryKey'>

/** Reads that failed and have not loaded since, because every realtime event fetches each active query again. */
const failing = new WeakSet<object>()

/**
 * Counts each read that starts failing, by the fixed name its key starts with and never the rest of the key or the message.
 * A refusal, such as a signed-out session, is an answer rather than a failure.
 */
function reportQueryFailure(error: unknown, query: FailedQuery) {
  if (typeof window === 'undefined' || !posthog.__loaded || isRequestRefusal(error) || failing.has(query)) return
  failing.add(query)
  const [name] = query.queryKey
  const offline = !navigator.onLine
  posthog.capture('query_load_failed', {
    query: typeof name === 'string' ? name : 'unknown',
    // Browsers report a request that never got an answer as a `TypeError`, each with its own message.
    reason: offline || (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) ? 'network' : 'error',
    offline,
  })
}

export function mutationErrorMessage(error: unknown, t: Messages) {
  const message = errorMessage(error, t.shell.query.mutationFailed)
  return message === messagesFor('en').shell.query.staleServerFunction ? t.shell.query.staleServerFunction : message
}

// The client is built before the router knows the request's language; mutations only fail in the browser, where the root sets `<html lang>`.
function documentMessages() {
  return messagesFor(resolveLocale(typeof document === 'undefined' ? undefined : document.documentElement.lang, undefined))
}
