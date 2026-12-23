import { AsyncLocalStorage } from 'node:async_hooks'
import { activeTelemetry, withServerSpan } from './optionalTelemetry'
import { acquireWorkLease, type WorkLocker } from './workLock'

type LeasedSweepOptions = {
  lockId: string
  sweep: () => Promise<unknown>
  /** `repeated` is true while the sweep keeps failing, so only the first failure of a streak needs an error report. */
  onError: (error: unknown, repeated: boolean) => void
  intervalMs: number
  workLocker?: WorkLocker
}

/** Runs a sweep in the context this module loaded in, since a timer otherwise keeps the request and span that started it. */
const detached = AsyncLocalStorage.snapshot()

/** A sweep that runs more often than this is measured without a span, which would mostly record that nothing was due. */
const SPAN_INTERVAL_MS = 60_000

/** Sweeps now and then on every interval; with a distributed locker, a scheduled round is skipped while another replica holds the lease. */
export function startLeasedSweep({ lockId, sweep, onError, intervalMs, workLocker }: LeasedSweepOptions) {
  let running: Promise<void> | undefined
  let stopped = false
  let failing = false
  // `auto-archive:<workspace>` is one job in every workspace, and metrics must not carry an id for each.
  const job = lockId.split(':', 1)[0]
  const measured = async () => {
    const startedAt = performance.now()
    let outcome = 'error'
    try {
      await (intervalMs < SPAN_INTERVAL_MS ? sweep() : withServerSpan(`job.${job}`, async () => await sweep()))
      outcome = 'success'
    } finally {
      activeTelemetry()?.count('job.runs', { job, outcome })
      activeTelemetry()?.duration('job.duration', performance.now() - startedAt, { job })
    }
  }
  const run = (waitForLease: boolean) => {
    if (stopped) return Promise.resolve()
    running ??= (async () => {
      const lease = workLocker ? await acquireWorkLease(workLocker, lockId, waitForLease) : undefined
      if (workLocker && !lease) return
      try {
        await measured()
        failing = false
      } finally {
        await lease?.release()
      }
    })()
      .catch((error: unknown) => {
        const repeated = failing
        failing = true
        onError(error, repeated)
      })
      .finally(() => (running = undefined))
    return running
  }
  const timer = detached(() => setInterval(() => void run(false), intervalMs))
  timer.unref()
  detached(() => void run(false))
  return {
    /** Starts a fresh sweep after any in flight, so a just-saved setting is read; another replica's sweep may have read the old one, so wait for its lease. */
    sweepNow: async () => {
      await running
      // A sweep that starts after the one awaited above has also read the new setting, so joining it is enough.
      await run(true)
    },
    stop: async () => {
      stopped = true
      clearInterval(timer)
      await running
    },
  }
}
