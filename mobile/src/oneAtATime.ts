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
