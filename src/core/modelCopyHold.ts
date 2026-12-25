/** How long a store model copy sits unchanged before another run takes it as abandoned rather than running. */
export const STALE_MODEL_COPY_MS = 15 * 60_000
const RENEW_INTERVAL_MS = 60_000
/** A run that could not renew its copy for this long stops writing, with time to spare before another run may take it. */
const RENEW_DEADLINE_MS = STALE_MODEL_COPY_MS - 5 * 60_000
/** An upload that takes no bytes for this long hangs. A store may read 50 MB at once and then send it over a slow line. */
const STALL_LIMIT_MS = 30 * 60_000

/**
 * Keeps a claimed store model copy looking alive while its file is written, however long the upload takes, so that only
 * a copy whose writer stopped or hangs goes idle. `signal` aborts once the claim is lost or this run gives it up.
 */
export class ModelCopyHold {
  private readonly stopping = new AbortController()
  private readonly timer: ReturnType<typeof setInterval>
  private renewedAt = Date.now()
  private movedAt = Date.now()
  private renewing: Promise<void> | undefined

  /**
   * `claim` moves the journal row on from `updatedAt` to `now`, and is false when another run changed the row since.
   * `onGivenUp` hears why this run gave up a copy nobody took from it.
   */
  constructor(
    private updatedAt: number,
    private readonly claim: (updatedAt: number, now: number) => Promise<boolean>,
    private readonly onGivenUp: (reason: Error) => void,
  ) {
    this.timer = setInterval(() => this.tick(), RENEW_INTERVAL_MS)
  }

  get signal() {
    return this.stopping.signal
  }

  /**
   * The model on its way to the store. It fails once the hold stops, so a store sends nothing after the request it has
   * open. `pipeThrough`'s own signal would wait for a pending write, which a hanging upload never takes.
   */
  watch(model: ReadableStream<Uint8Array>) {
    return model.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        start: (controller) => {
          this.signal.addEventListener('abort', () => controller.error(this.signal.reason), { once: true })
        },
        transform: (chunk, controller) => {
          this.movedAt = Date.now()
          controller.enqueue(chunk)
        },
      }),
    )
  }

  /** Ends the renewals. True while the copy is still this run's, which then has a whole idle window to finish it. */
  async release() {
    clearInterval(this.timer)
    await this.renewing
    if (!this.signal.aborted) await this.renew()
    return !this.signal.aborted
  }

  private tick() {
    const now = Date.now()
    if (now - this.renewedAt >= RENEW_DEADLINE_MS) return this.giveUp('it could not renew its claim')
    if (now - this.movedAt >= STALL_LIMIT_MS) return this.giveUp('its upload hangs')
    // A renewal that fails is tried again on the next tick, until the deadline.
    this.renewing ??= this.renew()
      .catch(() => undefined)
      .finally(() => (this.renewing = undefined))
  }

  private async renew() {
    const now = Math.max(Date.now(), this.updatedAt + 1)
    if (!(await this.claim(this.updatedAt, now))) return this.stop(new Error('another run took this store model copy'))
    this.updatedAt = now
    this.renewedAt = now
  }

  private giveUp(why: string) {
    const reason = new Error(`a store model copy stopped because ${why}`)
    this.stop(reason)
    this.onGivenUp(reason)
  }

  private stop(reason: Error) {
    clearInterval(this.timer)
    this.stopping.abort(reason)
  }
}
