import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reportRuntimeMetrics } from './runtimeMetrics'

const gauge = vi.fn()
const reported = (name: string) => gauge.mock.calls.filter(([metric]) => metric === name).map(([, value]) => value as number)
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  gauge.mockClear()
  vi.spyOn(process, 'memoryUsage').mockReturnValue({ rss: 100, heapTotal: 80, heapUsed: 60, external: 30, arrayBuffers: 20 })
  vi.spyOn(process, 'cpuUsage').mockReturnValue({ user: 20_000_000, system: 10_000_000 })
  stop = reportRuntimeMetrics(gauge, { instance: 'test' })
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('reports memory, processor share, and event-loop delay once a minute', () => {
  vi.advanceTimersByTime(60_000)
  expect(reported('process.memory.rss')).toEqual([100])
  expect(reported('process.cpu.utilization')).toEqual([0.5])
  expect(reported('process.event_loop.delay.max')).toHaveLength(1)
})

it('stops reporting when stopped', () => {
  stop()
  vi.advanceTimersByTime(180_000)
  expect(gauge).not.toHaveBeenCalled()
})
