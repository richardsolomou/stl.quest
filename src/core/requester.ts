import type { RequestContact } from './tracking'

/**
 * Who a new request is for, set apart from whoever makes it: a workspace member, or a contact without an account. Every way
 * of creating a request names one; left out, the request is the creator's own.
 */
export type Requester = { kind: 'member'; userId: string } | ({ kind: 'contact' } & RequestContact)

/** How a requester is stored on a request: exactly one of a member or a contact. */
export function requesterColumns(requester: Requester): { ownerUserId: string | null; contact: RequestContact | null } {
  return requester.kind === 'member'
    ? { ownerUserId: requester.userId, contact: null }
    : { ownerUserId: null, contact: { name: requester.name, email: requester.email } }
}

/** The requester a stored request was made for, so a repeat goes to the same person. */
export function storedRequester(request: { ownerUserId: string | null; contact: RequestContact | null }): Requester | undefined {
  if (request.ownerUserId) return { kind: 'member', userId: request.ownerUserId }
  return request.contact ? { kind: 'contact', ...request.contact } : undefined
}
