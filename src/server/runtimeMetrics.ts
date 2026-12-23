import { monitorEventLoopDelay } from 'node:perf_hooks'
import { detached } from './detached'

type Gauge = (name: string, value: number, options: { unit: string; attributes: Record<string, string> }) => unknown

const INTERVAL_MS = 60_000

/** Reports this process's memory, its share of one processor core, and how late its event loop ran, once a minute. */
export function reportRuntimeMetrics(gauge: Gauge, attributes: Record<string, string>) {
  const delay = monitorEventLoopDelay({ resolution: 20 })
  delay.enable()
  let cpu = process.cpuUsage()
  const report = () => {
    const memory = process.memoryUsage()
    const used = process.cpuUsage(cpu)
    cpu = process.cpuUsage()
    const measurements: [string, number, string][] = [
      ['process.memory.rss', memory.rss, 'byte'],
      ['process.memory.heap_used', memory.heapUsed, 'byte'],
      ['process.memory.external', memory.external, 'byte'],
      ['process.cpu.utilization', (used.user + used.system) / 1_000 / INTERVAL_MS, '1'],
      ['process.event_loop.delay.p99', delay.percentile(99) / 1e6, 'ms'],
      ['process.event_loop.delay.max', delay.max / 1e6, 'ms'],
    ]
    for (const [name, value, unit] of measurements) gauge(name, value, { unit, attributes })
    delay.reset()
  }
  const timer = detached(() => setInterval(report, INTERVAL_MS))
  timer.unref()
  return () => {
    clearInterval(timer)
    delay.disable()
  }
}
