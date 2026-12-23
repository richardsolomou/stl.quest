import diagnosticsChannel from 'node:diagnostics_channel'
import { bundledPostHog, defaultHost, hostVariable } from '../contracts/posthog'
import type { OptionalPostHogTelemetry } from './optionalTelemetry'
import { requestOutcome } from './requestTiming'

/**
 * The services STL Quest itself calls, by host or parent domain. Any other host belongs to someone's own server, store, or
 * link, so it counts as `other` and its name is never sent.
 */
const PROVIDERS: Record<string, string> = {
  'dropboxapi.com': 'dropbox',
  'googleapis.com': 'google',
  'graph.microsoft.com': 'microsoft',
  'login.microsoftonline.com': 'microsoft',
  'box.com': 'box',
  'myshopify.com': 'shopify',
  'exp.host': 'expo',
  'challenges.cloudflare.com': 'turnstile',
  'appleid.apple.com': 'apple',
  'github.com': 'github',
  'discord.com': 'discord',
  'gravatar.com': 'gravatar',
}

export function outboundProvider(origin: string) {
  const hostname = URL.parse(origin)?.hostname ?? ''
  // The application's own realtime server, or a service someone runs next to it.
  if (hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname)) return 'local'
  const known = Object.entries(PROVIDERS).find(([host]) => hostname === host || hostname.endsWith(`.${host}`))
  return known?.[1] ?? 'other'
}

type Request = { origin?: string | URL }
type Sink = Pick<OptionalPostHogTelemetry, 'count' | 'duration'>

/**
 * Counts and times every `fetch` this process makes, by provider, through the channels Node's `fetch` publishes on. It leaves
 * out PostHog, since sending a count would otherwise be counted. S3, Stripe, and mail
 * servers are not called with `fetch`; storage operations and emails have measurements of their own.
 */
export function observeOutboundRequests(telemetry: Sink, postHogHosts = hostsOf(process.env)) {
  const startedAt = new WeakMap<Request, number>()
  const settled = (request: Request, status?: number) => {
    const started = startedAt.get(request)
    // A connection that breaks while an answer is read reports an error after the answer was counted.
    if (started === undefined) return
    startedAt.delete(request)
    const provider = outboundProvider(String(request.origin))
    telemetry.count('external_request.requests', { provider, ...requestOutcome(status) })
    telemetry.duration('external_request.duration', performance.now() - started, { provider })
  }
  const listeners: [string, (message: unknown) => void][] = [
    [
      'undici:request:create',
      (message) => {
        const { request } = message as { request: Request }
        if (!postHogHosts.has(URL.parse(String(request.origin))?.host ?? '')) startedAt.set(request, performance.now())
      },
    ],
    [
      'undici:request:headers',
      (message) => {
        const { request, response } = message as { request: Request; response: { statusCode: number } }
        settled(request, response.statusCode)
      },
    ],
    ['undici:request:error', (message) => settled((message as { request: Request }).request)],
  ]
  for (const [name, listener] of listeners) diagnosticsChannel.subscribe(name, listener)
  return () => {
    for (const [name, listener] of listeners) diagnosticsChannel.unsubscribe(name, listener)
  }
}

function hostsOf(env: Record<string, string | undefined>) {
  const configured = [env[hostVariable], bundledPostHog?.host, bundledPostHog?.assetsHost, defaultHost]
  return new Set(configured.flatMap((url) => (url ? [URL.parse(url)?.host ?? ''] : [])))
}
