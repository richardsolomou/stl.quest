/** How long a store model copy sits unchanged before another run takes it as abandoned rather than running. */
export const STALE_MODEL_COPY_MS = 15 * 60_000
const RENEW_INTERVAL_MS = 60_000
/** A run that could not renew its copy for this long stops writing, with time to spare before another run may take it. */
const RENEW_DEADLINE_MS = STALE_MODEL_COPY_MS - 5 * 60_000

/**
 * Keeps a claimed store model copy looking alive while its file is written, however long the upload takes, so that only
 * a copy whose writer stopped goes idle. `signal` aborts once the claim is lost or could not be renewed in time.
 */
export class ModelCopyHold {
  private readonly stopping = new AbortController()
  private readonly timer: ReturnType<typeof setInterval>
  private renewedAt = Date.now()
  private renewing: Promise<void> | undefined

  /** `claim` moves the journal row on from `updatedAt` to `now`, and is false when another run changed the row since. */
  constructor(
    private updatedAt: number,
    private readonly claim: (updatedAt: number, now: number) => Promise<boolean>,
  ) {
    this.timer = setInterval(() => {
      if (Date.now() - this.renewedAt >= RENEW_DEADLINE_MS) return this.stop()
      // A renewal that fails is tried again on the next tick, until the deadline.
      this.renewing ??= this.renew()
        .catch(() => undefined)
        .finally(() => (this.renewing = undefined))
    }, RENEW_INTERVAL_MS)
  }

  get signal() {
    return this.stopping.signal
  }

  /** Ends the renewals. True while the copy is still this run's, which then has a whole idle window to finish it. */
  async release() {
    clearInterval(this.timer)
    await this.renewing
    if (!this.signal.aborted) await this.renew()
    return !this.signal.aborted
  }

  private async renew() {
    const now = Math.max(Date.now(), this.updatedAt + 1)
    if (!(await this.claim(this.updatedAt, now))) return this.stop()
    this.updatedAt = now
    this.renewedAt = now
  }

  private stop() {
    clearInterval(this.timer)
    this.stopping.abort(new Error('another run may take this model copy'))
  }
}
