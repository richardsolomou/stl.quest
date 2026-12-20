import { QueryClient } from '@tanstack/react-query'
import { isNotFound } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'
import { sessionQuery } from '../queries'
import { Route } from '../../routes/delete-account'

vi.mock('../../server/fns', () => ({}))

async function load(hosted: boolean) {
  const queryClient = new QueryClient()
  queryClient.setQueryData(sessionQuery().queryKey, { hosted } as never)
  const loader = Route.options.loader as (match: { context: { queryClient: QueryClient } }) => Promise<unknown>
  return loader({ context: { queryClient } })
}

describe('/delete-account', () => {
  it('serves the deletion page on the hosted service', async () => {
    await expect(load(true)).resolves.toMatchObject({ page: { path: '/delete-account', title: 'Delete your account — STL Quest' } })
  })

  it('is not found on a self-hosted install', async () => {
    const failure = await load(false).catch((error: unknown) => error)
    expect(isNotFound(failure)).toBe(true)
  })
})
