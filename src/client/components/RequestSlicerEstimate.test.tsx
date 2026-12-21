import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RequestSlicerEstimate as Estimate } from '../../core/slicerEstimates'
import { apiTokensQuery, quotingPresetsQuery, requestSlicerEstimateQuery, slicerEstimateReportQuery } from '../queries'
import { RequestSlicerEstimate } from './RequestSlicerEstimate'

const NOW = 1_800_000_000_000
const current = vi.hoisted(() => ({ now: undefined as number | undefined }))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params }: { children: ReactNode; params: { section: string } }) => (
    <a href={`/settings/${params.section}`}>{children}</a>
  ),
}))
vi.mock('../workspace', () => ({ useWorkspaceSlug: () => 'home' }))
vi.mock('../useNow', () => ({ useNow: () => current.now }))

const preset = { id: 'preset', name: 'Draft PLA', printerId: 'mk4' }
const report = {
  presetId: 'preset',
  estimated: 4,
  failed: {},
  accuracy: {
    slicer: { prints: 3, minutes: { median: 0.06, p90: 0.12 }, material: { median: 0.03, p90: 0.08 } },
    geometry: { prints: 3, minutes: { median: 0.31, p90: 0.6 }, material: { median: 0.12, p90: 0.2 } },
  },
  paired: { minutes: { prints: 3, slicer: 0.06, geometry: 0.31 }, material: { prints: 3, slicer: 0.03, geometry: 0.12 } },
}

/** A read that failed, as the query cache holds it once its fetch gave up. */
function failed(queryClient: QueryClient, queryKey: readonly unknown[]) {
  queryClient
    .getQueryCache()
    .build(queryClient, { queryKey })
    .setState({ status: 'error', error: new Error('offline'), fetchStatus: 'idle' })
}

function render(
  estimate: Estimate | null,
  {
    lastUsedAt,
    now = NOW,
    measured = true,
    tokensLoaded = true,
    failing,
  }: { lastUsedAt?: number; now?: number; measured?: boolean; tokensLoaded?: boolean; failing?: 'estimate' | 'report' } = {},
) {
  current.now = now
  // A failed read stays failed while the row renders, as it does once its own fetch gave up.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  const estimateKey = requestSlicerEstimateQuery('home', 'request').queryKey
  if (failing === 'estimate') failed(queryClient, estimateKey)
  else queryClient.setQueryData(estimateKey, estimate as never)
  queryClient.setQueryData(quotingPresetsQuery('home').queryKey, { quotingPresets: [preset] } as never)
  const reportKey = slicerEstimateReportQuery('home').queryKey
  if (failing === 'report') failed(queryClient, reportKey)
  else queryClient.setQueryData(reportKey, { presets: measured ? [report] : [] } as never)
  if (tokensLoaded)
    queryClient.setQueryData(apiTokensQuery('home').queryKey, {
      tokens: [{ id: 'worker', name: 'Worker', scope: 'estimate', lastUsedAt }],
    } as never)
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <RequestSlicerEstimate requestId="request" />
    </QueryClientProvider>,
  )
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('RequestSlicerEstimate', () => {
  it('shows nothing when no preset estimates the request', () => {
    expect(render(null)).toBe('')
  })

  it('shows the slicer’s figures per copy with its preset, engine, and how close the preset lands on recorded plates', () => {
    const text = render({ presetId: 'preset', status: 'done', seconds: 5400, grams: 42.5, engineVersion: '2.3.1' })
    expect(text).toContain('42.5 g · 1h 30m per copy')
    expect(text).toContain('Preset Draft PLA · 2.3.1')
    expect(text).toContain('On 3 recorded prints, this preset lands within 6% on time and 3% on filament for half of them.')
  })

  it('says when the preset has no recorded plates to measure it against', () => {
    expect(render({ presetId: 'preset', status: 'done', seconds: 60, grams: 1 }, { measured: false })).toContain(
      'Not yet measured against recorded plates.',
    )
  })

  it('says why the slicer could not estimate the model', () => {
    expect(render({ presetId: 'preset', status: 'failed', failureCode: 'unsupported_model' })).toContain(
      'Not estimated: model not supported',
    )
  })

  it('shows a request being estimated', () => {
    expect(render({ presetId: 'preset', status: 'slicing' })).toContain('The slicer worker is estimating it…')
  })

  it('points a waiting request at the settings only when no worker has been seen lately', () => {
    const waiting: Estimate = { presetId: 'preset', status: 'waiting' }
    expect(render(waiting, { lastUsedAt: NOW - 60_000 })).not.toContain('No slicer worker is connected.')
    const stale = render(waiting, { lastUsedAt: NOW - 60 * 60_000 })
    expect(stale).toContain('Waiting for the slicer worker')
    expect(stale).toContain('No slicer worker is connected. Slicer estimates settings')
    expect(render(waiting)).toContain('No slicer worker is connected.')
  })

  it('claims nothing about the worker while its tokens are still loading', () => {
    const text = render({ presetId: 'preset', status: 'waiting' }, { tokensLoaded: false })
    expect(text).toContain('Waiting for the slicer worker')
    expect(text).not.toContain('No slicer worker is connected.')
  })

  it('says the estimate could not load, with a retry, instead of showing nothing', () => {
    expect(render(null, { failing: 'estimate' })).toBe('Slicer estimate Could not load the slicer estimate. Retry')
  })

  it('says the preset’s error could not load, instead of calling it unmeasured', () => {
    const text = render({ presetId: 'preset', status: 'done', seconds: 60, grams: 1 }, { failing: 'report' })
    expect(text).toContain('Could not load its error against recorded plates.')
    expect(text).not.toContain('Not yet measured')
  })
})
