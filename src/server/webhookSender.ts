import http from 'node:http'
import https from 'node:https'
import { guardedAgents } from '../adapters/outbound'
import { WEBHOOK_TIMEOUT_MS, type WebhookAttemptResult } from '../core/webhooks'

/** Posts one webhook body and reports what came back; it never throws. */
export type WebhookSend = (url: string, body: string, headers: Record<string, string>) => Promise<WebhookAttemptResult>

/**
 * Posts with Node's HTTP client, giving up after `timeoutMs`. Redirects are not followed, so a 3xx fails the attempt.
 * With `guarded`, as on the hosted service, connections to private and loopback addresses are refused at connect time,
 * which also covers names that resolve there; a self-hosted install may post to its own network.
 */
export function webhookSender({ guarded, timeoutMs = WEBHOOK_TIMEOUT_MS }: { guarded: boolean; timeoutMs?: number }): WebhookSend {
  const agents = guarded
    ? guardedAgents()
    : { httpAgent: new http.Agent({ keepAlive: true }), httpsAgent: new https.Agent({ keepAlive: true }) }
  return (url, body, headers) =>
    new Promise((resolve) => {
      const started = performance.now()
      const elapsed = () => performance.now() - started
      let settled = false
      const settle = (result: WebhookAttemptResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      let request: http.ClientRequest
      try {
        const target = new URL(url)
        const client = target.protocol === 'https:' ? https : http
        request = client.request(target, {
          method: 'POST',
          agent: target.protocol === 'https:' ? agents.httpsAgent : agents.httpAgent,
          headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        })
      } catch {
        resolve({ kind: 'network', durationMs: 0 })
        return
      }
      const timer = setTimeout(() => {
        settle({ kind: 'timeout', durationMs: elapsed() })
        request.destroy()
      }, timeoutMs)
      request.on('response', (response) => {
        settle({ kind: 'response', status: response.statusCode ?? 0, durationMs: elapsed() })
        // Only the status matters; the receiver's body is never read or stored.
        response.destroy()
      })
      request.on('error', () => settle({ kind: 'network', durationMs: elapsed() }))
      request.end(body)
    })
}
