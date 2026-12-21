import { QueryClient } from '@tanstack/react-query'
import { SLICER_QUOTE_POLL_MS } from '../core/slicerQuotes'
import type { quotePublicRequest } from '../server/fns'
import { describe, expect, it, vi } from 'vitest'
import type { PublicPrintRequest, PublicRequestQueryResult } from '../core/types'
import {
  pendingEstimateRefetchInterval,
  slicerEstimateRefetchInterval,
  preloadSessionQueries,
  preloadSettingsSection,
  printersQuery,
  publicQuoteQuery,
  quotingPresetsQuery,
  removeRequestFromQueries,
  requestFormCaptchaQuery,
  restoreRequestQueries,
  sessionQuery,
  slicerEstimateReportQuery,
  slicerWorkerTokensQuery,
  webhookDeliveriesQuery,
} from './queries'
import type { SettingsSection } from './settingsSections'

const { getRequestFormCaptcha, slicerSectionFns } = vi.hoisted(() => ({
  getRequestFormCaptcha: vi.fn(async () => ({ siteKey: 'site-key' })),
  slicerSectionFns: {
    getQuotingPresets: vi.fn(async () => ({ quotingPresets: [{ id: 'mk4' }] })),
    getSlicerEstimateReport: vi.fn(async () => ({ presets: [{ presetId: 'mk4' }] })),
    getPrinters: vi.fn(async () => ({ profiles: [{ id: 'printer' }] })),
    getApiTokens: vi.fn(async () => ({ tokens: [{ id: 'worker' }] })),
  },
}))
vi.mock('../server/fns', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/fns')>()),
  getRequestFormCaptcha,
  ...slicerSectionFns,
}))

const request = {
  id: 'request-1',
  number: 1,
  name: 'Dragon',
  quantity: 1,
  counts: { pending: 1 },
  orders: {},
  hasThumbnail: false,
  createdAt: 1,
  updatedAt: 1,
  requesterId: 'user-1',
  requesterName: 'Requester',
  mine: true,
  canEdit: true,
  canDelete: true,
  canArchive: true,
  hasFile: true,
  hasSourceImage: false,
  hasPreview: false,
  material: null,
  hasMesh: false,
  groups: [],
} satisfies PublicPrintRequest

describe('preloadSessionQueries', () => {
  it('seeds the active workspace session query', async () => {
    const session = { identity: { workspaceSlug: 'workshop' } }
    const setQueryData = vi.fn()
    const queryClient = {
      ensureQueryData: vi.fn().mockResolvedValue(session),
      setQueryData,
    } as unknown as QueryClient

    await preloadSessionQueries(queryClient)

    expect(setQueryData).toHaveBeenCalledWith(['session', 'workshop'], session)
  })

  it('does not seed a workspace query for signed-out sessions', async () => {
    const setQueryData = vi.fn()
    const queryClient = {
      ensureQueryData: vi.fn().mockResolvedValue({ identity: null }),
      setQueryData,
    } as unknown as QueryClient

    await preloadSessionQueries(queryClient)

    expect(setQueryData).not.toHaveBeenCalled()
  })
})

describe('optimistic request deletion', () => {
  it('removes a request from every cached workspace view', async () => {
    const queryClient = new QueryClient()
    const result = {
      requests: [request],
      groups: [
        {
          id: 'group-1',
          name: 'Batch',
          color: 'blue',
          status: 'pending',
          items: [{ requestId: request.id, status: 'pending', count: 1, order: 1 }],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      facets: { requesters: [], total: 1, available: 1 },
    } satisfies PublicRequestQueryResult
    queryClient.setQueryData(['requests', 'workshop', {}], result)
    queryClient.setQueryData(['requests', 'workshop', { search: 'dragon' }], result)
    queryClient.setQueryData(['requests', 'other', {}], result)

    await removeRequestFromQueries(queryClient, 'workshop', request.id)

    expect(queryClient.getQueryData<PublicRequestQueryResult>(['requests', 'workshop', {}])?.requests).toEqual([])
    expect(queryClient.getQueryData<PublicRequestQueryResult>(['requests', 'workshop', { search: 'dragon' }])?.groups[0].items).toEqual([])
    expect(queryClient.getQueryData<PublicRequestQueryResult>(['requests', 'other', {}])?.requests).toEqual([request])
  })

  it('restores cached workspace views when deletion fails', async () => {
    const queryClient = new QueryClient()
    const result = {
      requests: [request],
      groups: [],
      facets: { requesters: [], total: 1, available: 1 },
    } satisfies PublicRequestQueryResult
    const queryKey = ['requests', 'workshop', {}] as const
    queryClient.setQueryData(queryKey, result)
    const snapshots = await removeRequestFromQueries(queryClient, 'workshop', 'request-1')

    restoreRequestQueries(queryClient, snapshots)

    expect(queryClient.getQueryData(queryKey)).toEqual(result)
  })
})

describe('slicerEstimateRefetchInterval', () => {
  const refetchInterval = (status?: string) => slicerEstimateRefetchInterval({ state: { data: status ? { status } : undefined } })

  it('reads a request’s slicer estimate again each minute while it waits for a worker or is being sliced', () => {
    expect([refetchInterval('waiting'), refetchInterval('slicing')]).toEqual([60_000, 60_000])
  })

  it('stops once the estimate is done or failed, or nothing estimates the request', () => {
    expect([refetchInterval('done'), refetchInterval('failed'), refetchInterval()]).toEqual([false, false, false])
  })
})

describe('pendingEstimateRefetchInterval', () => {
  function refetchInterval(requests?: PublicPrintRequest[]) {
    const data = requests && { requests, groups: [], facets: { requesters: [], total: 0, available: 0 } }
    return pendingEstimateRefetchInterval({ state: { data } })
  }

  it('polls while a print still waits for its estimate, so a dropped realtime connection cannot leave it pending', () => {
    expect(refetchInterval([request, { ...request, id: 'request-2', estimateGeometryStatus: 'running' }])).toBe(5_000)
    expect(refetchInterval([{ ...request, estimateGeometryStatus: 'pending' }])).toBe(5_000)
  })

  it('stops polling once every estimate has settled', () => {
    expect(refetchInterval()).toBe(false)
    expect(
      refetchInterval([
        { ...request, estimateGeometryStatus: 'ready' },
        { ...request, estimateGeometryStatus: 'failed' },
      ]),
    ).toBe(false)
  })
})

describe('preloadSettingsSection', () => {
  const admin = { identity: { role: 'admin', workspaceSlug: 'workshop' }, usageTracking: true }
  async function preloadedKeys(section: SettingsSection, session: unknown = admin) {
    const prefetchQuery = vi.fn().mockResolvedValue(undefined)
    const queryClient = { ensureQueryData: vi.fn().mockResolvedValue(session), prefetchQuery } as unknown as QueryClient
    await preloadSettingsSection(queryClient, section)
    return prefetchQuery.mock.calls.map(([options]) => options.queryKey)
  }

  it('loads the equipment section with the consumables it uses', async () => {
    expect(await preloadedKeys('equipment')).toEqual([
      ['equipment', 'workshop'],
      ['consumables', 'workshop'],
    ])
  })

  it('loads the pricing section with its rates and the print-rate calibration', async () => {
    expect(await preloadedKeys('pricing')).toEqual([
      ['price-calculator-settings', 'workshop'],
      ['estimate-calibration', 'workshop'],
    ])
  })

  it('loads the slicer estimates section with its presets, their report, the printers they bind to, and the worker tokens', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(sessionQuery().queryKey, admin as never)
    await preloadSettingsSection(queryClient, 'slicer-estimates')
    expect(queryClient.getQueryData(quotingPresetsQuery('workshop').queryKey)).toEqual({ quotingPresets: [{ id: 'mk4' }] })
    expect(queryClient.getQueryData(slicerEstimateReportQuery('workshop').queryKey)).toEqual({ presets: [{ presetId: 'mk4' }] })
    expect(queryClient.getQueryData(printersQuery('workshop').queryKey)).toEqual({ profiles: [{ id: 'printer' }] })
    expect(queryClient.getQueryData(slicerWorkerTokensQuery('workshop').queryKey)).toEqual({ tokens: [{ id: 'worker' }] })
    for (const read of Object.values(slicerSectionFns)) expect(read).toHaveBeenCalledWith({ data: { workspaceSlug: 'workshop' } })
  })

  it('loads the request form section with its settings and its captcha', async () => {
    expect(await preloadedKeys('request-form')).toEqual([
      ['request-form-settings', 'workshop'],
      ['request-form-captcha', 'workshop'],
    ])
  })

  it('asks the server for the captcha of the workspace in view', async () => {
    expect(await new QueryClient().fetchQuery(requestFormCaptchaQuery('workshop'))).toEqual({ siteKey: 'site-key' })
    expect(getRequestFormCaptcha).toHaveBeenCalledWith({ data: { workspaceSlug: 'workshop' } })
  })

  it('loads the consumables section with its stock when usage is tracked', async () => {
    expect(await preloadedKeys('consumables')).toContainEqual(['stock', 'workshop'])
  })

  it('leaves stock out of the consumables section when usage is not tracked', async () => {
    expect(await preloadedKeys('consumables', { ...admin, usageTracking: false })).not.toContainEqual(['stock', 'workshop'])
  })

  it('loads the Spoolman section with the library filaments it links to', async () => {
    expect(await preloadedKeys('spoolman')).toEqual([
      ['spoolman', 'workshop'],
      ['consumables', 'workshop'],
    ])
  })

  it('loads the webhooks section with its endpoints', async () => {
    expect(await preloadedKeys('webhooks')).toEqual([['webhooks', 'workshop']])
  })

  it('loads the online stores section with the materials its products print in', async () => {
    expect(await preloadedKeys('online-stores')).toEqual([
      ['store-connections', 'workshop'],
      ['consumables', 'workshop'],
    ])
  })

  it('waits for the section’s data while rendering on the server', async () => {
    let settle = () => {}
    const prefetchQuery = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)))
    const queryClient = { ensureQueryData: vi.fn().mockResolvedValue(admin), prefetchQuery } as unknown as QueryClient
    const preload = preloadSettingsSection(queryClient, 'email').then(() => 'loaded')
    await Promise.resolve()
    expect(await Promise.race([preload, new Promise((resolve) => setTimeout(() => resolve('waiting'), 10))])).toBe('waiting')
    settle()
  })

  it('switches sections in the browser without waiting, so the pane shows its own loading state', async () => {
    vi.stubGlobal('document', {})
    try {
      const prefetchQuery = vi.fn(() => new Promise<void>(() => {}))
      const queryClient = { ensureQueryData: vi.fn().mockResolvedValue(admin), prefetchQuery } as unknown as QueryClient
      await expect(preloadSettingsSection(queryClient, 'email')).resolves.toBeUndefined()
      expect(prefetchQuery).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('loads nothing for a member, whom the page sends away', async () => {
    expect(await preloadedKeys('equipment', { identity: { role: 'member', workspaceSlug: 'workshop' } })).toEqual([])
  })
})

describe('public quote query', () => {
  type PublicQuoteResult = Awaited<ReturnType<typeof quotePublicRequest>>
  const choices = { uploadId: '6f1c9a52-8b0e-4f4d-9a57-3c1e0d2b7a11', printType: 'filament' as const, quantity: 1 }

  it('asks again once a rate limit has passed or while the slicer estimates, and keeps a price for the visit', () => {
    // Query core runs no refetch interval outside a browser, so the policy is read from the options themselves.
    const options = publicQuoteQuery('farm', choices)
    const client = new QueryClient()
    const policy = (data: PublicQuoteResult) => {
      client.setQueryData(options.queryKey, data)
      // The cache types its queries by an untagged key; the options read nothing but the query's data.
      const query = client.getQueryCache().find({ queryKey: options.queryKey }) as unknown as Parameters<
        Extract<typeof options.staleTime, Function>
      >[0]
      return {
        staleTime: typeof options.staleTime === 'function' ? options.staleTime(query) : options.staleTime,
        refetchInterval: typeof options.refetchInterval === 'function' ? options.refetchInterval(query) : options.refetchInterval,
      }
    }

    expect(policy({ status: 'rate-limited', retryAfterSeconds: 2 })).toEqual({ staleTime: 0, refetchInterval: 2_000 })
    expect(policy({ status: 'estimating' })).toEqual({ staleTime: 0, refetchInterval: SLICER_QUOTE_POLL_MS })
    expect(
      policy({ status: 'quoted', quote: { currency: 'EUR', perCopy: 4, total: 4, minimumApplied: false, source: 'geometry' } }),
    ).toEqual({
      staleTime: Infinity,
      refetchInterval: false,
    })
    expect(options.retry).toBe(false)
  })
})

describe('webhookDeliveriesQuery', () => {
  const refetchInterval = (statuses: string[] | undefined, endpointEnabled = true) => {
    const interval = webhookDeliveriesQuery('workshop', 'endpoint-1', endpointEnabled).refetchInterval as (query: unknown) => number | false
    return interval({ state: { data: statuses?.map((status) => ({ status })) } })
  }

  it('keys an endpoint log by workspace and endpoint', () => {
    expect(webhookDeliveriesQuery('workshop', 'endpoint-1', true).queryKey).toEqual(['webhooks', 'workshop', 'deliveries', 'endpoint-1'])
  })

  it('refreshes every 5 seconds only while a delivery is pending', () => {
    expect(refetchInterval(['succeeded', 'pending'])).toBe(5_000)
    expect(refetchInterval(['succeeded', 'failed'])).toBe(false)
    expect(refetchInterval(undefined)).toBe(false)
  })

  it('stops refreshing while the endpoint is off, since nothing is sent to it', () => {
    expect(refetchInterval(['pending'], false)).toBe(false)
  })
})
