// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiToken } from '../../../core/apiTokens'
import type { QuotingPreset } from '../../../core/quotingPresets'
import type { PresetEstimateReport } from '../../../core/slicerEstimates'
import type { PublicQuoteGate } from '../../../core/slicerQuotes'
import type { PrinterProfile } from '../../../core/types'
import { apiTokensQuery, printersQuery, quotingPresetsQuery, slicerEstimateReportQuery } from '../../queries'
import { SlicerEstimatesPane } from './SlicerEstimatesPane'

const server = vi.hoisted(() => {
  // What the server holds, so each save answers with the list it now has, as the real one does.
  const stored = { items: [] as { id: string; archived?: boolean }[], quotes: {} as Record<string, { enabled: boolean }> }
  const save = ({ data }: { data: { item: { id: string } } }) => {
    stored.items = stored.items.some(({ id }) => id === data.item.id)
      ? stored.items.map((item) => (item.id === data.item.id ? data.item : item))
      : [...stored.items, data.item]
    return { items: stored.items }
  }
  return {
    stored,
    createInventoryItem: vi.fn(async (input: { data: { item: { id: string } } }) => save(input)),
    updateInventoryItem: vi.fn(async (input: { data: { item: { id: string } } }) => save(input)),
    setInventoryItemArchived: vi.fn(async ({ data }: { data: { id: string; archived: boolean } }) => {
      stored.items = stored.items.map((item) => (item.id === data.id ? { ...item, archived: data.archived } : item))
      return { items: stored.items }
    }),
    getApiTokens: vi.fn(),
    getSlicerEstimateReport: vi.fn(),
    saveSlicerQuoteSettings: vi.fn(async ({ data }: { data: { workspaceSlug: string; enabled: boolean } }) => {
      stored.quotes[data.workspaceSlug] = { enabled: data.enabled }
      return stored.quotes[data.workspaceSlug]
    }),
  }
})
const { getApiTokens, getSlicerEstimateReport } = server
/** The preset the mocked server holds under `id`, as the pane last saved it. */
const stored = (id: string) => server.stored.items.find((item) => item.id === id)
vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, children, className }: { params: { section: string }; children: ReactNode; className?: string }) => (
    <a href={`/settings/${params.section}`} className={className}>
      {children}
    </a>
  ),
}))
vi.mock('../../../server/fns', () => ({
  createInventoryItem: server.createInventoryItem,
  updateInventoryItem: server.updateInventoryItem,
  setInventoryItemArchived: server.setInventoryItemArchived,
  deleteInventoryItem: vi.fn(),
  getApiTokens: server.getApiTokens,
  getSlicerEstimateReport: server.getSlicerEstimateReport,
  saveSlicerQuoteSettings: server.saveSlicerQuoteSettings,
}))
vi.mock('../../workspace', () => ({ useWorkspaceSlug: () => 'home' }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const now = Date.now()
const printers = [
  { id: 'mk4', name: 'MK4 · A', printType: 'filament' },
  { id: 'form', name: 'Form 3', printType: 'resin' },
] as PrinterProfile[]
const profiles = { machine: '{"name":"MK4 0.4"}', process: '{"name":"0.20mm"}', filament: '{"name":"PLA"}' }
const presets: QuotingPreset[] = [
  { id: 'any', name: 'Any PLA', engine: 'orcaslicer', profiles, digest: 'a' },
  { id: 'mk4', name: 'MK4 PLA', printerId: 'mk4', engine: 'orcaslicer', profiles, digest: 'b' },
  { id: 'later', name: 'Later PLA', engine: 'orcaslicer', profiles, digest: 'c' },
  { id: 'old', name: 'Old PETG', engine: 'orcaslicer', profiles, digest: 'd', archived: true },
]
const reports: PresetEstimateReport[] = [
  {
    presetId: 'mk4',
    estimated: 12,
    failed: { invalid_preset: 2 },
    accuracy: {
      slicer: { prints: 5, minutes: { median: 0.06, p90: 0.12 }, material: { median: 0.03, p90: 0.08 } },
      geometry: { prints: 5, minutes: { median: 0.31, p90: 0.6 }, material: { median: 0.12, p90: 0.2 } },
    },
  },
  { presetId: 'any', estimated: 0, failed: {}, accuracy: { slicer: { prints: 0 }, geometry: { prints: 0 } } },
]
const fewPrints: PublicQuoteGate = { status: 'few_prints', presetId: 'any', prints: 0 }
const token = (extra: Partial<ApiToken>): ApiToken => ({
  id: 'token',
  name: 'Token',
  scope: 'estimate',
  createdAt: now - 86_400_000,
  createdBy: { id: 'admin', name: 'Ada' },
  ...extra,
})
const tokens = [
  token({ id: 'garage', name: 'Garage worker', lastUsedAt: now - 2 * 60_000 }),
  token({ id: 'nas', name: 'NAS worker', lastUsedAt: now - 3 * 3_600_000 }),
  token({ id: 'new', name: 'New worker' }),
  token({ id: 'form', name: 'Order form', scope: 'write', lastUsedAt: now }),
]

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.clearAllMocks()
  vi.useRealTimers()
})

/** Renders the pane over loaded data; a read named in `unloaded` is left for the pane to fetch from the mocked server. */
async function renderPane(
  data: {
    presets?: QuotingPreset[]
    tokens?: ApiToken[]
    unloaded?: 'report' | 'tokens'
    quotes?: { enabled: boolean; gate: PublicQuoteGate }
  } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  server.stored.items = data.presets ?? presets
  server.stored.quotes = { home: { enabled: data.quotes?.enabled ?? false } }
  queryClient.setQueryData(quotingPresetsQuery('home').queryKey, { quotingPresets: data.presets ?? presets })
  if (data.unloaded !== 'report')
    queryClient.setQueryData(slicerEstimateReportQuery('home').queryKey, {
      presets: reports,
      quotes: data.quotes ?? { enabled: false, gate: fewPrints },
    })
  queryClient.setQueryData(printersQuery('home').queryKey, { profiles: printers, runs: [] } as never)
  if (data.unloaded !== 'tokens')
    queryClient.setQueryData(apiTokensQuery('home').queryKey, {
      tokens: data.tokens ?? tokens,
      apiUrl: 'https://prints.example.com/api/v1',
    })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <SlicerEstimatesPane />
      </QueryClientProvider>,
    ),
  )
  return container
}

const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim()
const button = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label)!
async function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  await act(async () => void input.dispatchEvent(new Event('input', { bubbles: true })))
}
const activeRows = (container: Element) => [...container.querySelectorAll('[data-quoting-presets] li')].map(text)

describe('SlicerEstimatesPane', () => {
  it('lists each Slicer worker token with when its worker last called, and leaves other tokens out', async () => {
    const container = await renderPane()
    const workers = [...container.querySelectorAll('[data-slicer-workers] li')].map(text)

    expect(workers).toEqual([
      'Garage workerLast seen 2 minutes agoConnected',
      'NAS workerLast seen 3 hours agoNot connected',
      'New workerNever connectedNot connected',
    ])
    expect(container.querySelector('a[href="/settings/api"]')?.textContent).toBe('Manage tokens in API settings')
  })

  it('shows a worker as connected once it calls in, without the page being opened again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const idle = token({ id: 'garage', name: 'Garage worker' })
    getApiTokens.mockResolvedValue({ tokens: [{ ...idle, lastUsedAt: Date.now() }], apiUrl: 'https://prints.example.com/api/v1' })
    const container = await renderPane({ tokens: [idle] })
    expect(text(container.querySelector('[data-slicer-workers] li'))).toBe('Garage workerNever connectedNot connected')

    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(text(container.querySelector('[data-slicer-workers] li'))).toBe('Garage workerLast seen this minuteConnected')
  })

  it('says when the worker tokens could not load, instead of claiming there are none, and loads them on retry', async () => {
    getApiTokens.mockRejectedValueOnce(new Error('offline'))
    const container = await renderPane({ unloaded: 'tokens' })
    await vi.waitFor(() => expect(container.textContent).toContain('Could not load the Slicer worker tokens'))
    expect(container.textContent).not.toContain('No Slicer worker token yet.')
    expect(container.querySelector('a[href="/settings/api"]')?.textContent).toBe('Manage tokens in API settings')

    getApiTokens.mockResolvedValueOnce({ tokens, apiUrl: 'https://prints.example.com/api/v1' })
    await act(async () => button(container.querySelector('[data-slicer-workers]')!, 'Retry').click())

    await vi.waitFor(() => expect(container.querySelectorAll('[data-slicer-workers] li')).toHaveLength(3))
    expect(container.textContent).not.toContain('Could not load the Slicer worker tokens')
  })

  it('says when what the presets estimated could not load, and shows it on retry', async () => {
    getSlicerEstimateReport.mockRejectedValueOnce(new Error('offline'))
    const container = await renderPane({ unloaded: 'report' })
    await vi.waitFor(() => expect(container.textContent).toContain('Could not load what the presets estimated'))
    expect(activeRows(container)).toContain('MK4 PLAFor MK4 · A')

    getSlicerEstimateReport.mockResolvedValueOnce({ presets: reports, quotes: { enabled: false, gate: fewPrints } })
    await act(async () => button(container, 'Retry').click())

    await vi.waitFor(() => expect(activeRows(container)).toContain('MK4 PLAFor MK4 · A12 estimated · 2 failed · time ±6% · filament ±3%'))
    expect(container.textContent).not.toContain('Could not load what the presets estimated')
  })

  it('says why the public quote preset does not price public quotes yet, and when it does', async () => {
    const gateLine = async (quotes: { enabled: boolean; gate: PublicQuoteGate }) => {
      const container = await renderPane({ quotes })
      const line = text(container.querySelector('[data-testid="slicer-quotes-gate"]'))
      await act(async () => root?.unmount())
      return line
    }

    expect(await gateLine({ enabled: true, gate: { status: 'no_preset' } })).toBe(
      'Add a preset for any printer first: the public form picks no printer, so it estimates with that one.',
    )
    expect(await gateLine({ enabled: true, gate: { status: 'few_prints', presetId: 'any', prints: 3 } })).toBe(
      'Any PLA is measured on 3 of the 5 recorded prints it needs before it prices public quotes. Until then the form prices from geometry.',
    )
    expect(await gateLine({ enabled: true, gate: { status: 'less_accurate', presetId: 'any', measure: 'material' } })).toBe(
      'Any PLA lands further off on filament than the geometry estimate does on the same prints, so the form keeps pricing from geometry.',
    )
    expect(await gateLine({ enabled: true, gate: { status: 'no_comparison', presetId: 'any', measure: 'minutes' } })).toBe(
      'Any PLA has no geometry estimate of print time on its recorded prints to compare with, so it does not price public quotes yet.',
    )
    expect(await gateLine({ enabled: false, gate: { status: 'ready', presetId: 'any' } })).toBe(
      'Any PLA is ready: on recorded plates it lands no further off than the geometry estimate.',
    )
    expect(await gateLine({ enabled: true, gate: { status: 'ready', presetId: 'any' } })).toBe(
      'Any PLA prices public quotes: on recorded plates it lands no further off than the geometry estimate.',
    )
  })

  it('shows the public quote preset’s error beside the geometry estimate, and saves the opt-in as it changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const container = await renderPane({ quotes: { enabled: false, gate: { status: 'ready', presetId: 'mk4' } } })
    const section = container.querySelector('#slicer-quotes')!.closest('fieldset')!
    expect(text(section.querySelector('[data-testid="quoting-preset-accuracy"]'))).toContain(
      'This preset6% · 12%3% · 8%Geometry estimate31% · 60%12% · 20%',
    )

    await act(async () => container.querySelector<HTMLButtonElement>('#slicer-quotes')!.click())
    // Past the autosave's pause, on a fake clock.
    await act(() => vi.advanceTimersByTimeAsync(1_000))

    expect(server.stored.quotes).toEqual({ home: { enabled: true } })
    expect(section.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
    expect(text(container.querySelector('[data-testid="slicer-quotes-gate"]'))).toMatch(/^MK4 PLA prices public quotes/)
  })

  it('points to API settings to make a token when there is none', async () => {
    const container = await renderPane({ tokens: [] })

    expect(container.textContent).toContain('No Slicer worker token yet.')
    expect(container.querySelector('a[href="/settings/api"]')?.textContent).toBe('Create a token in API settings')
  })

  it('summarises each active preset: its printer, whether an earlier one comes first, and what it estimated', async () => {
    const container = await renderPane()
    const rows = [...container.querySelectorAll('[data-quoting-presets] li')].map(text)

    expect(rows).toEqual([
      'Any PLAFor any filament printer without its own preset0 estimated',
      'MK4 PLAFor MK4 · A12 estimated · 2 failed · time ±6% · filament ±3%',
      'Later PLAFor any filament printer without its own presetNot used: Any PLA comes first',
    ])
    expect(container.textContent).toContain('Archived presets')
    expect(container.textContent).toContain('Old PETG')
  })

  it('opens a preset with its estimates and its error beside the geometry estimate on the same prints', async () => {
    const container = await renderPane()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit MK4 PLA"]')!.click())
    const dialog = document.querySelector('[role="dialog"]')!

    expect(dialog.textContent).toContain('12 estimated · 2 failed (preset not valid)')
    expect(text(dialog.querySelector('[data-testid="quoting-preset-accuracy"]'))).toContain(
      'Measured on 5 recorded printsAgainst recorded platesPrint timeFilamentThis preset6% · 12%3% · 8%Geometry estimate31% · 60%12% · 20%',
    )
    expect(text(dialog.querySelector('[data-testid="quoting-preset-machine-state"]'))).toBe('MK4 0.4')
  })

  it('saves an edited preset, archives it from its dialog, and restores an archived one', async () => {
    const container = await renderPane()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit MK4 PLA"]')!.click())
    await type(document.querySelector<HTMLInputElement>('#quoting-preset-name')!, ' MK4 PLA fine ')
    await act(async () => button(document.querySelector('[role="dialog"]')!, 'Done').click())

    expect(stored('mk4')).toMatchObject({ name: 'MK4 PLA fine' })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Edit MK4 PLA fine"]')!.click())
    expect(document.querySelector<HTMLInputElement>('#quoting-preset-name')!.value).toBe('MK4 PLA fine')

    await act(async () => button(document.querySelector('[role="dialog"]')!, 'Archive').click())
    expect(stored('mk4')).toMatchObject({ archived: true })
    expect(activeRows(container).some((row) => row?.startsWith('MK4 PLA fine'))).toBe(false)

    const archived = [...container.querySelectorAll('tr')].find((row) => row.textContent?.includes('Old PETG'))!
    await act(async () => button(archived, 'Restore').click())
    await vi.waitFor(() => expect(activeRows(container).some((row) => row?.startsWith('Old PETG'))).toBe(true))
    expect(stored('old')).toMatchObject({ archived: false })
  })

  it('creates a new preset only once it has a name and all three profiles, refusing a file that is not a profile', async () => {
    const container = await renderPane({ presets: [] })
    expect(container.textContent).toContain('No presets yet.')
    await act(async () => button(container, 'Add preset').click())
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Needs a name, a printer profile, a process profile, and a filament profile to save')

    // Reading a chosen file resolves on its own; each step waits for what the dialog shows once it has.
    const choose = async (kind: string, contents: string, shows: string) => {
      const input = dialog.querySelector<HTMLInputElement>(`#quoting-preset-${kind}`)!
      Object.defineProperty(input, 'files', { configurable: true, value: [new File([contents], `${kind}.json`)] })
      await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
      await vi.waitFor(() => expect(dialog.textContent).toContain(shows))
    }
    await choose('machine', '[not a profile]', 'This file is not a profile exported as JSON.')
    await choose('machine', '{ "name": "MK4 0.4", "inherits": "Prusa MK4" }', 'MK4 0.4')
    await choose('process', '{"name":"0.20mm"}', '0.20mm')
    await choose('filament', '{"name":"PLA"}', 'Needs a name to save')
    expect(dialog.textContent).not.toContain('This file is not a profile')
    expect(server.stored.items).toEqual([])

    const name = dialog.querySelector<HTMLInputElement>('#quoting-preset-name')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'MK4 PLA')
    await act(async () => void name.dispatchEvent(new Event('input', { bubbles: true })))
    await act(async () => button(dialog, 'Done').click())

    expect(server.stored.items).toEqual([
      expect.objectContaining({
        name: 'MK4 PLA',
        engine: 'orcaslicer',
        profiles: { machine: '{"inherits":"Prusa MK4","name":"MK4 0.4"}', process: '{"name":"0.20mm"}', filament: '{"name":"PLA"}' },
      }),
    ])
  })
})
