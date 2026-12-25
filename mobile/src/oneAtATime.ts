/** Runs `run` for one call at a time, and ignores a call that comes while the last one still runs. */
export function oneAtATime<T>(run: (value: T) => Promise<void>) {
  let running = false
  return async (value: T) => {
    if (running) return
    running = true
    try {
      await run(value)
    } finally {
      running = false
    }
  }
}

/**
 * Runs `run` for each value in the order they came, one at a time, and ignores a value that already runs or waits. A run
 * that fails ends only itself.
 */
export function inTurn<T>(run: (value: T) => Promise<void>) {
  const queued = new Set<T>()
  let last = Promise.resolve()
  return (value: T) => {
    if (queued.has(value)) return last
    queued.add(value)
    last = last
      .then(() => run(value))
      .catch(() => undefined)
      .finally(() => void queued.delete(value))
    return last
  }
}
