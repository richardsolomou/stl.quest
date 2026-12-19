import { normalizeEmail } from './identity'
import type { RequestContact } from './tracking'

/**
 * Who a new request is for, set apart from whoever makes it: a workspace member, or a contact without an account. Every way
 * of creating a request names one; left out, the request is the creator's own.
 */
export type Requester = { kind: 'member'; userId: string } | ({ kind: 'contact' } & RequestContact)

/** Whether making a request for this requester takes an admin: anyone may make their own, only admins one for someone else. */
export function requesterNeedsAdmin(requester: Requester | undefined, actorId: string) {
  return Boolean(requester) && !(requester?.kind === 'member' && requester.userId === actorId)
}

/** How a requester is stored on a request: exactly one of a member or a contact, whose email is kept in one form so one person's requests group together. */
export function requesterColumns(requester: Requester): { ownerUserId: string | null; contact: RequestContact | null } {
  return requester.kind === 'member'
    ? { ownerUserId: requester.userId, contact: null }
    : { ownerUserId: null, contact: { name: requester.name.trim(), email: normalizeEmail(requester.email) } }
}

/** The requester a stored request was made for, so a repeat goes to the same person. */
export function storedRequester(request: { ownerUserId: string | null; contact: RequestContact | null }): Requester | undefined {
  if (request.ownerUserId) return { kind: 'member', userId: request.ownerUserId }
  return request.contact ? { kind: 'contact', ...request.contact } : undefined
}
