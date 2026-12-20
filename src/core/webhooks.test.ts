import { describe, expect, it } from 'vitest'
import type { PrintRequest } from './types'
import {
  copyMoveEvents,
  parseWebhookUrl,
  plateMoveEvent,
  requestDeletedEvent,
  webhookAttemptOutcome,
  webhookEventBody,
  webhookEventSelection,
  webhookNextAttemptAt,
  webhookRequest,
  webhookRetryAt,
  webhookStatusClass,
  webhookSwitchOffDue,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  WEBHOOK_SWITCH_OFF_AFTER_MS,
} from './webhooks'

const request: PrintRequest = {
  id: 'request-1',
  number: 7,
  name: 'Bracket',
  fileName: 'bracket.stl',
  filePath: 'requests/request-1/bracket.stl',
  quantity: 3,
  ownerUserId: 'user-1',
  ownerEmail: 'owner@example.com',
  ownerName: 'Owner',
  contact: null,
  trackingToken: 'member-tracking-secret',
  counts: { todo: 1, up_next: 0, in_progress: 0, post_processing: 0, done: 2 },
  orders: {},
  notes: 'Matte black',
  sourceImagePath: 'requests/request-1/cover.png',
  thumbnailPath: 'requests/request-1/thumb.png',
  previewPath: 'requests/request-1/preview.glb',
  hasThumbnail: true,
  requestedPrintType: 'filament',
  printerId: 'printer-1',
  createdAt: Date.UTC(2026, 0, 1),
  updatedAt: Date.UTC(2026, 0, 2),
}

describe('webhook delivery policy', () => {
  it('delivers on 2xx, retries network errors, timeouts, 5xx and 429, and fails other responses at once', () => {
    expect(webhookAttemptOutcome({ kind: 'response', status: 204, durationMs: 5 }, 1)).toBe('succeeded')
    for (const result of [
      { kind: 'network', durationMs: 5 },
      { kind: 'timeout', durationMs: 10_000 },
      { kind: 'response', status: 500, durationMs: 5 },
      { kind: 'response', status: 503, durationMs: 5 },
      { kind: 'response', status: 429, durationMs: 5 },
    ] as const)
      expect(webhookAttemptOutcome(result, 1)).toBe('retry')
    for (const status of [301, 400, 401, 404, 410, 422])
      expect(webhookAttemptOutcome({ kind: 'response', status, durationMs: 5 }, 1)).toBe('failed')
  })

  it('stops retrying after the eighth attempt', () => {
    const serverError = { kind: 'response', status: 500, durationMs: 5 } as const
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(8)
    expect(webhookAttemptOutcome(serverError, 7)).toBe('retry')
    expect(webhookAttemptOutcome(serverError, 8)).toBe('failed')
  })

  it('backs off exponentially over about a day', () => {
    expect(WEBHOOK_RETRY_DELAYS_MS).toHaveLength(WEBHOOK_MAX_ATTEMPTS - 1)
    for (let index = 1; index < WEBHOOK_RETRY_DELAYS_MS.length; index++)
      expect(WEBHOOK_RETRY_DELAYS_MS[index]).toBeGreaterThanOrEqual(WEBHOOK_RETRY_DELAYS_MS[index - 1])
    const total = WEBHOOK_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    expect(total).toBeGreaterThan(22 * 3_600_000)
    expect(total).toBeLessThan(26 * 3_600_000)
    expect(webhookRetryAt(1, 1_000)).toBe(1_000 + WEBHOOK_RETRY_DELAYS_MS[0])
    expect(webhookRetryAt(7, 1_000)).toBe(1_000 + WEBHOOK_RETRY_DELAYS_MS[6])
  })

  it('classes results without their bodies', () => {
    expect(webhookStatusClass({ kind: 'response', status: 204, durationMs: 1 })).toBe('2xx')
    expect(webhookStatusClass({ kind: 'response', status: 429, durationMs: 1 })).toBe('4xx')
    expect(webhookStatusClass({ kind: 'response', status: 503, durationMs: 1 })).toBe('5xx')
    expect(webhookStatusClass({ kind: 'timeout', durationMs: 1 })).toBe('timeout')
    expect(webhookStatusClass({ kind: 'network', durationMs: 1 })).toBe('network')
  })

  it('switches an endpoint off once it has failed every attempt for three days', () => {
    expect(webhookSwitchOffDue(undefined, Date.now())).toBe(false)
    expect(webhookSwitchOffDue(0, WEBHOOK_SWITCH_OFF_AFTER_MS - 1)).toBe(false)
    expect(webhookSwitchOffDue(0, WEBHOOK_SWITCH_OFF_AFTER_MS)).toBe(true)
  })
})

describe('webhook endpoints', () => {
  it('accepts http and https URLs without credentials', () => {
    expect(parseWebhookUrl('https://hooks.example.com/stl')?.hostname).toBe('hooks.example.com')
    expect(parseWebhookUrl('http://192.168.1.20:8123/api/webhook/print')?.port).toBe('8123')
    for (const url of ['ftp://example.com', 'https://user:pass@example.com', 'not a url', `https://example.com/${'a'.repeat(2_000)}`])
      expect(parseWebhookUrl(url)).toBeUndefined()
  })

  it('keeps known event types once each, in the contract order', () => {
    expect(webhookEventSelection(['copies.ready', 'request.created', 'copies.ready'])).toEqual(['request.created', 'copies.ready'])
    expect(webhookEventSelection([])).toBeUndefined()
    expect(webhookEventSelection(['request.created', 'request.copiesMoved'])).toBeUndefined()
    expect(webhookEventSelection('request.created')).toBeUndefined()
  })
})

describe('webhook payloads', () => {
  it("carries a request's public fields and stage counts, never its storage paths or the requester's email", () => {
    const payload = webhookRequest(request)
    expect(payload).toEqual({
      id: 'request-1',
      number: 7,
      tag: 'SQ-7',
      name: 'Bracket',
      quantity: 3,
      stages: { todo: 1, up_next: 0, in_progress: 0, post_processing: 0, done: 2 },
      notes: 'Matte black',
      source_url: null,
      print_type: 'filament',
      printer_id: 'printer-1',
      requester: { id: 'user-1', name: 'Owner' },
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z',
      archived_at: null,
    })
    const serialized = JSON.stringify(payload)
    for (const secret of ['requests/request-1', 'owner@example.com', 'bracket.stl', 'member-tracking-secret'])
      expect(serialized).not.toContain(secret)
  })

  it("names a contact requester without an ID, and never sends their email or the request's tracking token", () => {
    const fromContact: PrintRequest = {
      ...request,
      ownerUserId: null,
      ownerEmail: 'guest@example.com',
      ownerName: 'Guest',
      contact: { name: 'Guest', email: 'guest@example.com' },
      trackingToken: 'tracking-secret',
    }
    const payload = webhookRequest(fromContact)
    expect(payload.requester).toEqual({ id: null, name: 'Guest' })
    const serialized = JSON.stringify(payload)
    for (const secret of ['guest@example.com', 'tracking-secret']) expect(serialized).not.toContain(secret)
  })

  it('adds copies.ready to a move into the last stage', () => {
    expect(copyMoveEvents(request, { from: 'todo', to: 'in_progress', count: 1 }).map(({ type }) => type)).toEqual(['copies.moved'])
    const [moved, ready] = copyMoveEvents(request, { from: 'post_processing', to: 'done', count: 2 })
    expect(moved).toMatchObject({
      type: 'copies.moved',
      data: { from: { id: 'post_processing', name: 'Finishing' }, to: { id: 'done', name: 'Ready' }, count: 2 },
    })
    expect(ready).toMatchObject({ type: 'copies.ready', data: { from: { id: 'post_processing', name: 'Finishing' }, count: 2 } })
  })

  it('names a deleted request without the rest of it', () => {
    expect(requestDeletedEvent(request)).toEqual({
      type: 'request.deleted',
      data: { request: { id: 'request-1', number: 7, tag: 'SQ-7', name: 'Bracket' } },
    })
  })

  it('finishes a plate leaving Printing forward and fails one sent back before Printing', () => {
    const plate = { id: 'plate-1', number: 3, printerId: 'printer-1' }
    const copies = [{ requestId: 'request-1', count: 2 }]
    expect(plateMoveEvent(plate, 'in_progress', 'post_processing', copies)).toEqual({
      type: 'plate.finished',
      data: {
        plate: { id: 'plate-1', number: 3, printer_id: 'printer-1' },
        from: { id: 'in_progress', name: 'Printing' },
        to: { id: 'post_processing', name: 'Finishing' },
        copies: [{ request_id: 'request-1', count: 2 }],
      },
    })
    expect(plateMoveEvent(plate, 'in_progress', 'done', copies)?.type).toBe('plate.finished')
    expect(plateMoveEvent(plate, 'in_progress', 'up_next', copies)?.type).toBe('plate.failed')
    expect(plateMoveEvent(plate, 'post_processing', 'todo', copies)?.type).toBe('plate.failed')
    expect(plateMoveEvent(plate, 'post_processing', 'done', copies)).toBeUndefined()
    expect(plateMoveEvent(plate, 'in_progress', 'done', [])).toBeUndefined()
  })

  it('serializes the body receivers dedupe on', () => {
    expect(
      JSON.parse(
        webhookEventBody({ id: 'event-1', type: 'request.deleted', createdAt: Date.UTC(2026, 0, 3), data: { request: { id: 'r' } } }),
      ),
    ).toEqual({
      id: 'event-1',
      type: 'request.deleted',
      created_at: '2026-01-03T00:00:00.000Z',
      data: { request: { id: 'r' } },
    })
  })
})

describe('webhookNextAttemptAt', () => {
  it('shows a pending delivery its next attempt only while the endpoint is on and the time is still ahead', () => {
    expect(webhookNextAttemptAt({ nextAttemptAt: 2_000 }, true, 1_000)).toBe(2_000)
    expect(webhookNextAttemptAt({ nextAttemptAt: 2_000 }, false, 1_000)).toBeUndefined()
    expect(webhookNextAttemptAt({ nextAttemptAt: 1_000 }, true, 1_000)).toBeUndefined()
    expect(webhookNextAttemptAt({ nextAttemptAt: 500 }, true, 1_000)).toBeUndefined()
    expect(webhookNextAttemptAt({}, true, 1_000)).toBeUndefined()
  })
})
