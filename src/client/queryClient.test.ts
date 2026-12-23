// @vitest-environment happy-dom
import { posthog } from 'posthog-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { RequestRefusal } from '../core/error'
import { messagesFor } from '../core/i18n'
import { createQueryClient, mutationErrorMessage } from './queryClient'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

it('refetches an immediately stale query on its next fetch', async () => {
  const client = createQueryClient()
  const queryFn = vi.fn(async () => 'current')
  try {
    await client.fetchQuery({ queryKey: ['freshness'], queryFn })
    await client.fetchQuery({ queryKey: ['freshness'], queryFn })
    expect(queryFn).toHaveBeenCalledTimes(2)
  } finally {
    client.clear()
  }
})

describe('mutation errors', () => {
  it('shows a failure without a component error handler', async () => {
    const queryClient = createQueryClient()
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationFn: async () => {
        throw new Error('move failed')
      },
    })

    await expect(mutation.execute(undefined)).rejects.toThrow('move failed')
    expect(toast.error).toHaveBeenCalledWith('move failed')
  })

  it('shows a useful message for an unknown failure', async () => {
    const queryClient = createQueryClient()
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationFn: async () => Promise.reject(null),
    })

    await expect(mutation.execute(undefined)).rejects.toBeNull()
    expect(toast.error).toHaveBeenCalledWith('Something went wrong. Please try again.')
  })
})

describe('mutationErrorMessage', () => {
  it('translates the stale server function notice', () => {
    const stale = new Error(messagesFor('en').shell.query.staleServerFunction)
    expect(mutationErrorMessage(stale, messagesFor('de'))).toBe('STL Quest wurde aktualisiert. Laden Sie die Seite neu, um fortzufahren.')
  })

  it('keeps other server messages as they arrived', () => {
    expect(mutationErrorMessage(new Error('workspace not found'), messagesFor('fr'))).toBe('workspace not found')
  })
})

describe('query failures', () => {
  let client: ReturnType<typeof createQueryClient>
  const capture = vi.spyOn(posthog, 'capture').mockReturnValue(undefined)
  const load = (queryFn: () => Promise<unknown>) =>
    client.fetchQuery({ queryKey: ['requests', 'private-workspace'], queryFn, retry: false }).catch(() => undefined)
  const fail = () => Promise.reject(new Error('Ada’s dragon is missing'))

  beforeEach(() => {
    capture.mockClear()
    client = createQueryClient()
    posthog.__loaded = true
  })
  afterEach(() => {
    client.clear()
    posthog.__loaded = false
  })

  it('names the read, never its key or message', async () => {
    await load(fail)
    expect(capture.mock.calls).toEqual([['query_load_failed', { query: 'requests', reason: 'error', offline: false }]])
  })

  it('tells a lost connection from an error', async () => {
    await load(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(capture).toHaveBeenCalledWith('query_load_failed', expect.objectContaining({ reason: 'network' }))
  })

  it('counts a read again only once it has loaded in between', async () => {
    await load(fail)
    await load(fail)
    expect(capture).toHaveBeenCalledTimes(1)
    await load(async () => 'loaded')
    await load(fail)
    expect(capture).toHaveBeenCalledTimes(2)
  })

  it('does not count a refusal', async () => {
    await load(() => Promise.reject(new RequestRefusal('sign in first', 401)))
    expect(capture).not.toHaveBeenCalled()
  })
})
