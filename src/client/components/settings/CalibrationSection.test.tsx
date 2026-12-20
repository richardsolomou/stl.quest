// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CalibrationReport } from '../../../core/estimateCalibration'
import type { PrinterProfile } from '../../../core/types'
import { estimateCalibrationQuery, printersQuery } from '../../queries'
import { CalibrationSection } from './CalibrationSection'

const { updateInventoryItem } = vi.hoisted(() => ({
  updateInventoryItem: vi.fn(async ({ data }: { data: { item: unknown } }) => ({ items: [data.item] })),
}))
vi.mock('@tanstack/react-start', () => ({ useServerFn: <T,>(fn: T) => fn }))
vi.mock('../../../server/fns', () => ({
  updateInventoryItem,
  createInventoryItem: vi.fn(),
  setInventoryItemArchived: vi.fn(),
  deleteInventoryItem: vi.fn(),
}))
vi.mock('../../workspace', () => ({ useWorkspaceSlug: () => 'home' }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const profiles = [
  { id: 'a', name: 'X1C A', printType: 'filament' },
  { id: 'b', name: 'X1C B', printType: 'filament', pinnedGramsPerHour: 160 },
  { id: 'c', name: 'Mini', printType: 'filament' },
] as PrinterProfile[]

const report: CalibrationReport = {
  printers: [
    {
      id: 'a',
      name: 'X1C A',
      source: 'calibrated',
      gramsPerHour: 150,
      prints: 6,
      measured: { source: 'calibrated', gramsPerHour: 150, prints: 6 },
    },
    {
      id: 'b',
      name: 'X1C B',
      source: 'pinned',
      gramsPerHour: 160,
      prints: 0,
      measured: { source: 'calibrated', gramsPerHour: 140, prints: 7 },
    },
    { id: 'c', name: 'Mini', source: 'default', prints: 2, measured: { source: 'default', prints: 2 } },
  ],
  supportsAndWastePercent: {},
  error: {
    calibrated: { prints: 6, minutes: { median: 0.06, p90: 0.22 } },
    uncalibrated: { prints: 6, minutes: { median: 2.44, p90: 2.85 } },
  },
}

function section(calibration: CalibrationReport) {
  const queryClient = new QueryClient()
  queryClient.setQueryData(estimateCalibrationQuery('home').queryKey, calibration)
  queryClient.setQueryData(printersQuery('home').queryKey, { profiles, runs: [] } as never)
  return (
    <QueryClientProvider client={queryClient}>
      <CalibrationSection workspaceSlug="home" />
    </QueryClientProvider>
  )
}

function render(calibration: CalibrationReport) {
  return renderToStaticMarkup(section(calibration))
}

/** Types into a number field as a browser does: an entry it cannot read reports '' with `validity.badInput` set. */
function type(field: HTMLInputElement, entry: { value: string; badInput: boolean }) {
  Object.defineProperty(field, 'validity', { configurable: true, value: { badInput: entry.badInput } })
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, entry.value)
  act(() => void field.dispatchEvent(new Event('input', { bubbles: true })))
}

describe('CalibrationSection', () => {
  it('shows each filament printer’s rate and where it came from', () => {
    const html = render(report)
    expect(html).toContain('150 g/h, measured from 6 prints')
    expect(html).toContain('160 g/h, pinned · Its plates measured 140 g/h from 7 prints')
    expect(html).toContain('Default rate: 2 of 5 prints recorded')
    expect(html).toContain('value="160"')
  })

  it('compares calibrated and default estimates against the recorded prints', () => {
    const html = render(report)
    expect(html).toContain('Accuracy against 6 recorded prints')
    expect(html).toContain('6% · 22%')
    expect(html).toContain('244% · 285%')
  })

  it('stays hidden without a filament printer', () => {
    expect(render({ ...report, printers: [] })).toBe('')
  })

  it('clears a pin whose unreadable entry is deleted, without the range warning', async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    await act(async () => root.render(section(report)))
    const field = container.querySelector<HTMLInputElement>('[aria-label="Pinned rate for X1C B (g/h)"]')!

    type(field, { value: '', badInput: true })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Pin a rate from 1 to 2000 g/h.')
    type(field, { value: '', badInput: false })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(field.getAttribute('aria-invalid')).toBeNull()

    await act(async () => root.unmount())
    expect(updateInventoryItem).toHaveBeenCalledWith({
      data: expect.objectContaining({ inventory: 'printers', item: expect.objectContaining({ id: 'b', pinnedGramsPerHour: undefined }) }),
    })
  })
})
