import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { EXPO_PUSH_TOKEN } from '../core/pushDevices'
import { MESSAGES_PER_REQUEST } from './expoPush'

/** Test support: a local stand-in for Expo's push API. */
export const EXPO_ACCESS_TOKEN = 'expo-access-token'

type Answer = { status: number; body?: unknown } | 'drop'
type Received = { path: string; authorization?: string; body: unknown }

/**
 * Stands in for Expo's push API. It accepts only what Expo accepts: the project's access token, at most a hundred
 * messages addressed to Expo push tokens, and at most a thousand receipt ids. Unscripted calls get Expo's answers.
 */
export class FakeExpo {
  readonly received: Received[] = []
  private readonly scripted: Record<string, Answer[]> = {}
  private readonly server = http.createServer((request, response) => void this.answer(request, response))
  receipts: Record<string, unknown> = {}
  origin = ''

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop() {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  /** The next answers to `path`, before it falls back to its usual one. */
  script(path: 'send' | 'getReceipts', ...answers: Answer[]) {
    this.scripted[path] = [...(this.scripted[path] ?? []), ...answers]
  }

  sent() {
    return this.received.filter(({ path }) => path === 'send').flatMap(({ body }) => body as Record<string, unknown>[])
  }

  private async answer(request: http.IncomingMessage, response: http.ServerResponse) {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const path = request.url?.split('/').at(-1) ?? ''
    const body = JSON.parse(raw) as unknown
    this.received.push({ path, authorization: request.headers.authorization, body })
    const scripted = this.scripted[path]?.shift()
    if (scripted === 'drop') return void response.socket?.destroy()
    const answer = scripted ?? this.usual(path, request.headers.authorization, body)
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body ?? {}))
  }

  private usual(path: string, authorization: string | undefined, body: unknown): { status: number; body?: unknown } {
    if (authorization !== `Bearer ${EXPO_ACCESS_TOKEN}`) return { status: 401 }
    if (path === 'send') {
      const messages = body as { to?: unknown }[]
      if (!Array.isArray(messages) || messages.length > MESSAGES_PER_REQUEST) return { status: 400 }
      if (!messages.every(({ to }) => typeof to === 'string' && EXPO_PUSH_TOKEN.test(to))) return { status: 400 }
      return { status: 200, body: { data: messages.map(({ to }) => ({ status: 'ok', id: `ticket-${String(to)}` })) } }
    }
    const { ids } = body as { ids?: unknown }
    if (!Array.isArray(ids) || ids.length > 1_000) return { status: 400 }
    return { status: 200, body: { data: Object.fromEntries(ids.filter((id) => id in this.receipts).map((id) => [id, this.receipts[id]])) } }
  }
}
