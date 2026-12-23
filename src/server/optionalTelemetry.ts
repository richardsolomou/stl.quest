import type { BeforeSendFn } from 'posthog-node'
import type { Telemetry } from '../core/types'
import { withoutBoundValues, withoutEmailAddresses, withoutValuesInMessage } from './databaseErrors'
import { currentRequestLogContext } from './requestContext'
import { observeServerFunction } from './rpcTelemetry'
import { createTelemetry, type LogSeverity } from './telemetry'

type RpcObserver = <T>(request: Request | undefined, work: () => Promise<T>) => Promise<T>
type Attributes = Record<string, string | number | boolean>
/** How work ended, on its span; an `expected` failure, such as a missing file, leaves the span unfailed. */
type SpanOutcome = { outcome: string; expected?: boolean; attributes?: Attributes }
export type SpanOptions<T> = {
  attributes?: Attributes
  /** Reads the outcome of work that answers a failure rather than throwing it, such as a 500 response. */
  result?: (value: T) => SpanOutcome
  failure?: (error: unknown) => SpanOutcome
}

let active: OptionalPostHogTelemetry | undefined

/** The running application's telemetry, for work that no composition root hands one to; undefined while none runs. */
export const activeTelemetry = () => active

export function setActiveTelemetry(telemetry?: OptionalPostHogTelemetry) {
  active = telemetry
}

/** Runs a server function inside the running application's telemetry span, or plainly when none is active. */
export const observeRpc: RpcObserver = async (request, work) => (active ? active.rpcObserver(request, work) : work())

/** Names the current request's person and workspace on the span already open, once the request's own check has found them. */
export const describeActiveSpan = () => active?.describeActiveSpan()

/** A thrown 4xx answer tells the caller what to change, so it is no fault of the work. */
export const refusal = (error: unknown): SpanOutcome =>
  error instanceof Response && error.status < 500 ? { outcome: 'refused', expected: true } : { outcome: 'error' }

type Measured<T> = SpanOptions<T> & { count: string; duration: string; metricAttributes: Attributes; span?: string }

/** `withServerSpan`, with a count by outcome and a duration beside it; without `span`, those alone. */
export async function measured<T>({ count, duration, metricAttributes, span, ...options }: Measured<T>, work: () => Promise<T>) {
  const startedAt = performance.now()
  let outcome = 'success'
  try {
    return await (span ? withServerSpan(span, work, options) : work())
  } catch (error) {
    outcome = options.failure?.(error).outcome ?? 'error'
    throw error
  } finally {
    active?.count(count, { ...metricAttributes, outcome })
    active?.duration(duration, performance.now() - startedAt, metricAttributes)
  }
}

/** Runs work inside a span of the running application's telemetry, or plainly when none is active. */
export const withServerSpan = <T>(name: string, work: () => Promise<T>, options?: SpanOptions<T>): Promise<T> =>
  active ? active.span(name, work, options) : work()

/**
 * Server telemetry behind the deployment's telemetry setting, which may change while the server runs. The PostHog client is
 * created the first time telemetry is on, so a deployment that keeps it off never creates one, and exception autocapture
 * installs no handlers.
 */
export class OptionalPostHogTelemetry implements Telemetry {
  private created: ReturnType<typeof createTelemetry> | undefined
  readonly rpcObserver: RpcObserver

  constructor(
    private readonly enabled: () => boolean,
    private readonly context: Record<string, string> = {},
  ) {
    this.client()
    this.rpcObserver = (request, work) => {
      const telemetry = this.client()
      if (!telemetry) return work()
      let failed: { error: unknown } | undefined
      const observed = observeServerFunction(telemetry, request, async () => {
        try {
          return await work()
        } catch (error) {
          failed = { error }
          throw withoutMessage(error)
        } finally {
          // The person is known only once the function's own sign-in check has run.
          this.describeActiveSpan()
        }
      })
      return observed.catch((error: unknown) => {
        throw failed ? failed.error : error
      })
    }
  }

  describeActiveSpan() {
    this.client()?.posthog.getActiveSpan()?.setAttributes(requestAttributes())
  }

  capture(identity: string, event: string, properties?: Record<string, unknown>) {
    const workspaceId = currentRequestLogContext()?.workspace_id
    this.client()?.posthog.capture({
      distinctId: identity,
      event,
      properties: { ...(workspaceId ? { workspace_id: workspaceId } : {}), ...properties, ...this.context },
    })
  }

  exception(error: unknown, properties?: Record<string, unknown>) {
    const telemetry = this.client()
    if (!telemetry) return
    const { posthogDistinctId, sessionId, ...context } = { ...currentRequestLogContext(), ...properties }
    telemetry.posthog.captureException(withoutBoundValues(error), {
      ...(typeof posthogDistinctId === 'string' ? { distinctId: posthogDistinctId } : {}),
      properties: { ...context, ...(typeof sessionId === 'string' ? { $session_id: sessionId } : {}) },
    })
  }

  /** Sends a Pino record as a PostHog log. */
  log({ level, msg, time: _time, ...attributes }: Record<string, unknown>) {
    this.client()?.log(typeof level === 'number' ? severityFor(level) : 'info', typeof msg === 'string' ? msg : '', attributes)
  }

  /**
   * Runs work inside a span, a child of the one already open. A failure is recorded by its class alone, never its message,
   * which can name a file or a storage folder; the error itself reaches the caller unchanged.
   */
  async span<T>(name: string, work: () => Promise<T>, { attributes = {}, result, failure }: SpanOptions<T> = {}): Promise<T> {
    const telemetry = this.client()
    if (!telemetry) return work()
    const settled = await telemetry.posthog.withSpan(name, { attributes: { ...requestAttributes(), ...attributes } }, async (span) => {
      try {
        const value = await work()
        const ended = result?.(value) ?? { outcome: 'success', expected: true }
        span.setAttributes({ outcome: ended.outcome, ...ended.attributes })
        if (!ended.expected) span.setStatus('error', ended.outcome)
        return { value }
      } catch (error) {
        const { outcome, expected } = failure?.(error) ?? { outcome: 'error' }
        const type = errorType(error)
        span.setAttributes({ outcome, 'error.type': type })
        if (!expected) span.setStatus('error', type)
        // Returned rather than thrown, so the SDK does not attach the error's message to the span.
        return { error }
      }
    })
    if ('error' in settled) throw settled.error
    return settled.value
  }

  count(name: string, attributes: Attributes = {}) {
    this.client()?.posthog.metrics.count(name, 1, { attributes })
  }

  duration(name: string, milliseconds: number, attributes: Attributes = {}) {
    this.client()?.posthog.metrics.histogram(name, milliseconds, { unit: 'ms', attributes })
  }

  /**
   * Applies a changed setting to the client itself: off drops the spans still open, such as the one of the request that
   * turned it off, and sends what was recorded while on straight away. The SDK still retries a delivery
   * that PostHog did not accept.
   */
  async settingChanged() {
    const telemetry = this.created
    if (this.enabled()) {
      await telemetry?.posthog.enable()
      return
    }
    await telemetry?.posthog.disable()
    // Not awaited, because saving the setting must not wait on PostHog.
    if (telemetry) void Promise.all([telemetry.flush(), telemetry.posthog.metrics.flush()]).catch(() => undefined)
  }

  gauge(name: string, value: number, options: { unit: string; attributes: Attributes }) {
    this.client()?.posthog.metrics.gauge(name, value, options)
  }

  async shutdown() {
    await this.created?.shutdown()
  }

  private client() {
    if (!this.enabled()) return undefined
    return (this.created ??= createTelemetry(process.env, {
      serviceVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'development',
      resourceAttributes: this.context.deployment_type ? { deployment_type: this.context.deployment_type } : {},
      beforeSend: this.beforeSend,
    }))
  }

  /**
   * The last stop for every event. Exception autocapture and anything still queued skip the check of the setting that
   * each method makes, and an uncaught failed query skips `withoutBoundValues`.
   */
  private readonly beforeSend: BeforeSendFn = (event) => {
    if (!event || !this.enabled()) return null
    if (event.event !== '$exception') return event
    return { ...event, properties: withoutExceptionValues({ ...event.properties, ...this.context }) }
  }
}

export function withTelemetryContext(telemetry: Telemetry, context: Record<string, unknown>): Telemetry {
  return {
    capture: (identity, event, properties) => telemetry.capture(identity, event, { ...properties, ...context }),
    exception: (error, properties) => telemetry.exception(error, { ...properties, ...context }),
  }
}

const errorType = (error: unknown) => (error instanceof Error ? error.name : error instanceof Response ? 'Response' : typeof error)

/**
 * What a server function's span records of its failure. The SDK attaches the message and stack of whatever is thrown inside
 * a span, and those can hold an address or a folder; error tracking keeps the cleaned error. A response stays as the cause,
 * because its status tells a refusal from a fault.
 */
function withoutMessage(error: unknown) {
  const type = errorType(error)
  const response = error instanceof Error && error.cause instanceof Response ? error.cause : undefined
  return Object.assign(new Error(type, response && { cause: response }), { name: type, stack: type })
}

function requestAttributes(): Attributes {
  const { posthogDistinctId, sessionId, workspace_id: workspaceId, request_id: requestId } = currentRequestLogContext() ?? {}
  return {
    ...(posthogDistinctId ? { posthogDistinctId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(workspaceId ? { workspace_id: workspaceId } : {}),
    ...(requestId ? { request_id: requestId } : {}),
  }
}

/** PostHog parses frames from a stack that repeats the message, so an entry that lost a query's values loses its stack too. */
function withoutExceptionValues(properties: Record<string, unknown>) {
  const list = properties.$exception_list
  if (!Array.isArray(list)) return properties
  const $exception_list = list.map((entry: { type?: unknown; value?: unknown; stacktrace?: unknown }) => {
    if (typeof entry.value !== 'string') return entry
    const cut = withoutValuesInMessage(entry.type, entry.value)
    const value = withoutEmailAddresses(cut)
    if (cut === entry.value) return { ...entry, value }
    const { stacktrace: _, ...rest } = entry
    return { ...rest, value }
  })
  return { ...properties, $exception_list }
}

// Pino's trace and fatal levels have no OTLP severity of their own in `telemetry.log`.
function severityFor(level: number): LogSeverity {
  if (level >= 50) return 'error'
  if (level >= 40) return 'warn'
  if (level >= 30) return 'info'
  return 'debug'
}
