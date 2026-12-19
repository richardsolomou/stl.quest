/**
 * Delivery through Expo's push service, which fronts APNs and FCM for the STL Quest app.
 *
 * Nothing here throws into its caller: a notification is a courtesy, and a push service that is slow or down must not
 * fail or delay the change that caused it. Tokens identify a person's phone, so they never reach a log line.
 */

/** `path` is an app-relative destination the app checks before it opens it. */
export type PushMessage = { to: string; title: string; body: string; path: string }

/** Resolves to how many messages Expo accepted for delivery. */
export type PushSender = { send(messages: readonly PushMessage[]): Promise<number> }

export type PushLog = (event: string, detail: Record<string, unknown>) => void

type ExpoPushSenderOptions = {
  accessToken: string
  /** Called with devices Expo says no longer exist, so they stop being sent to. */
  onUnregistered: (tokens: string[]) => Promise<void> | void
  log: PushLog
  origin?: string
  /** Waits between attempts. */
  sleep?: (milliseconds: number) => Promise<void>
  /** Runs the receipt check later; receipts are ready within minutes and kept for a day. */
  later?: (work: () => void, milliseconds: number) => void
}

export const EXPO_PUSH_ORIGIN = 'https://exp.host'
export const MESSAGES_PER_REQUEST = 100
const RECEIPTS_PER_REQUEST = 1_000
const REQUEST_TIMEOUT_MS = 10_000
export const PUSH_ATTEMPTS = 3
const RETRY_BASE_MS = 1_000
export const RECEIPT_DELAY_MS = 15 * 60_000
/** How long an offline phone is still worth reaching: a day-old notice has usually been seen some other way. */
export const PUSH_TTL_SECONDS = 24 * 60 * 60

type Outcome = { status?: unknown; id?: unknown; details?: { error?: unknown } }

/** Expo's replies are read as untrusted JSON: an object whose fields are checked before use. */
function isRecord(value: unknown): value is Outcome & Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function expoPushSenderFromEnvironment(
  options: Pick<ExpoPushSenderOptions, 'onUnregistered' | 'log'>,
  environment: NodeJS.ProcessEnv = process.env,
): PushSender | undefined {
  const accessToken = environment.EXPO_PUSH_ACCESS_TOKEN?.trim()
  return accessToken ? expoPushSender({ ...options, accessToken }) : undefined
}

export function expoPushSender(options: ExpoPushSenderOptions): PushSender {
  const origin = options.origin ?? EXPO_PUSH_ORIGIN
  const sleep = options.sleep ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)))
  const later = options.later ?? ((work, milliseconds) => setTimeout(work, milliseconds).unref())
  const { log } = options

  /**
   * The parsed body of a successful answer, or undefined once retrying stops helping. Every request retries a rate
   * limit, which Expo answers before it sends anything. A send that fails any other way, by a lost answer or a server
   * error, may already have reached some phones, and a pushed notice can't be recalled, so only `idempotent`
   * requests, which change nothing, retry after one.
   */
  async function post(path: string, body: unknown, idempotent: boolean): Promise<unknown> {
    for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(RETRY_BASE_MS * 2 ** (attempt - 2))
      try {
        const response = await fetch(`${origin}${path}`, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${options.accessToken}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        if (response.ok) return (await response.json()) as unknown
        log('push_request_refused', { status: response.status, attempt })
        if (response.status !== 429 && !(idempotent && response.status >= 500)) return undefined
      } catch (error) {
        log('push_request_failed', { error: error instanceof Error ? error.name : 'unknown', attempt })
        if (!idempotent) return undefined
      }
    }
    return undefined
  }

  async function forget(tokens: string[]) {
    if (tokens.length === 0) return
    try {
      await options.onUnregistered(tokens)
    } catch (error) {
      log('push_device_cleanup_failed', { error: error instanceof Error ? error.name : 'unknown' })
    }
  }

  async function checkReceipts(tickets: Map<string, string>) {
    const gone: string[] = []
    for (const ids of chunks([...tickets.keys()], RECEIPTS_PER_REQUEST)) {
      const answer = await post('/--/api/v2/push/getReceipts', { ids }, true)
      const receipts = isRecord(answer) && isRecord(answer.data) ? answer.data : {}
      for (const [id, receipt] of Object.entries(receipts)) {
        const token = tickets.get(id)
        if (!token || !isRecord(receipt) || receipt.status !== 'error') continue
        if (receipt.details?.error === 'DeviceNotRegistered') gone.push(token)
        else log('push_receipt_failed', { error: errorCode(receipt) })
      }
    }
    await forget(gone)
  }

  return {
    async send(messages) {
      const gone: string[] = []
      const tickets = new Map<string, string>()
      for (const batch of chunks(messages, MESSAGES_PER_REQUEST)) {
        const answer = await post(
          '/--/api/v2/push/send',
          batch.map((message) => ({
            to: message.to,
            title: message.title,
            body: message.body,
            data: { path: message.path },
            sound: 'default',
            ttl: PUSH_TTL_SECONDS,
            channelId: 'default',
          })),
          false,
        )
        const sent = isRecord(answer) && Array.isArray(answer.data) ? (answer.data as unknown[]) : []
        sent.forEach((ticket, index) => {
          const token = batch[index]?.to
          if (!token || !isRecord(ticket)) return
          if (ticket.status === 'ok' && typeof ticket.id === 'string') tickets.set(ticket.id, token)
          else if (ticket.details?.error === 'DeviceNotRegistered') gone.push(token)
          else if (ticket.status === 'error') log('push_ticket_failed', { error: errorCode(ticket) })
        })
      }
      await forget(gone)
      if (tickets.size > 0) {
        // Runs outside any caller, so a failure here would otherwise surface as an unhandled rejection.
        later(
          () =>
            void checkReceipts(tickets).catch((error: unknown) =>
              log('push_receipt_check_failed', { error: error instanceof Error ? error.name : 'unknown' }),
            ),
          RECEIPT_DELAY_MS,
        )
      }
      return tickets.size
    },
  }
}

/** Expo's documented error codes are short words; anything else could echo a token back. */
function errorCode(outcome: Outcome) {
  const code = outcome.details?.error
  return typeof code === 'string' && /^[A-Za-z]{1,64}$/.test(code) ? code : 'unknown'
}

function chunks<Item>(items: readonly Item[], size: number) {
  const batches: Item[][] = []
  for (let start = 0; start < items.length; start += size) batches.push(items.slice(start, start + size))
  return batches
}
