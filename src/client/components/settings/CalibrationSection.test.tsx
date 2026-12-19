import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CalibrationReport } from '../../../core/estimateCalibration'
import type { PrinterProfile } from '../../../core/types'
import { estimateCalibrationQuery, printersQuery } from '../../queries'
import { CalibrationSection } from './CalibrationSection'

vi.mock('../../workspace', () => ({ useWorkspaceSlug: () => 'home' }))
vi.mock('../../inventory', () => ({ useInventory: () => ({ save: vi.fn() }) }))
vi.mock('../../useAutosave', () => ({ useAutosave: () => undefined }))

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

function render(calibration: CalibrationReport) {
  const queryClient = new QueryClient()
  queryClient.setQueryData(estimateCalibrationQuery('home').queryKey, calibration)
  queryClient.setQueryData(printersQuery('home').queryKey, { profiles, runs: [] } as never)
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <CalibrationSection workspaceSlug="home" />
    </QueryClientProvider>,
  )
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
})
