import type { ParsedOrder } from './orderEmail'

/**
 * Orders that arrived by email and wait for someone to confirm them. Only the parsed lines are kept, never the email
 * itself or its sender, so whatever reads the email must keep text that is not a product out of the lines. Confirming
 * or discarding an order clears its lines, and every order goes 30 days after it arrived.
 */
export const PENDING_ORDER_DAYS = 30

const PENDING_ORDER_MS = PENDING_ORDER_DAYS * 86_400_000

/** An order waiting to be confirmed, as the workspace sees it. */
export type PendingOrder = ParsedOrder & { id: string; receivedAt: number }

/** A pending order with the ID of the message it came in, which receives it only once per workspace. */
export type ReceivedOrder = PendingOrder & { messageId: string }

/** The newest arrival time that has expired by `now`; an order received after it is still pending. */
export function pendingOrderCutoff(now: number) {
  return now - PENDING_ORDER_MS
}
