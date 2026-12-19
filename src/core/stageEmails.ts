import type { EmailTemplateKind } from './email'
import type { RequestContact } from './tracking'
import type { StatusId } from './workflow'

/** The workspace setting that holds which stage emails it sends. */
export const STAGE_EMAILS_SETTING = 'stage-emails'

/** Copies move in batches, so a request hears about each stage at most once in this window. */
export const STAGE_EMAIL_WINDOW_MS = 10 * 60_000

/**
 * The moments that can email a request's requester, in the order a request meets them. Moving copies into `status` sends
 * the moment's email; `received` and `archived` come from creating and archiving the request. `print-ready` keeps the
 * template kind the ready email had before the other stages existed, so templates saved for it still apply.
 */
export const stageEmails = [
  { id: 'received', template: 'request-received', enabledByDefault: true },
  { id: 'printing', template: 'request-printing', status: 'in_progress', enabledByDefault: false },
  { id: 'finishing', template: 'request-finishing', status: 'post_processing', enabledByDefault: false },
  { id: 'ready', template: 'print-ready', status: 'done', enabledByDefault: true },
  { id: 'archived', template: 'request-archived', enabledByDefault: false },
] as const satisfies readonly { id: string; template: EmailTemplateKind; status?: StatusId; enabledByDefault: boolean }[]

export type StageEmail = (typeof stageEmails)[number]['id']
export type StageEmailSettings = Record<StageEmail, boolean>

export function isStageEmail(value: unknown): value is StageEmail {
  return stageEmails.some(({ id }) => id === value)
}

/** The stored switches over the defaults, ignoring anything that is not a known stage's boolean. */
export function stageEmailSettings(stored: unknown): StageEmailSettings {
  const saved = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {}
  return Object.fromEntries(
    stageEmails.map(({ id, enabledByDefault }) => [id, typeof saved[id] === 'boolean' ? saved[id] : enabledByDefault]),
  ) as StageEmailSettings
}

/** The template kinds of the stage emails, in stage order. */
export const stageEmailTemplateKinds: EmailTemplateKind[] = stageEmails.map(({ template }) => template)

export function stageEmailTemplate(stage: StageEmail): EmailTemplateKind {
  return stageEmails.find(({ id }) => id === stage)!.template
}

/** The stage email that copies arriving in `status` send, if any. */
export function stageEmailForStatus(status: string): StageEmail | undefined {
  return stageEmails.find((stage) => 'status' in stage && stage.status === status)?.id
}

export type StageEmailRecipient =
  | { kind: 'member'; userId: string; email: string; name: string }
  | { kind: 'contact'; email: string; name: string }

export type StageEmailRequest = {
  ownerUserId: string | null
  ownerEmail: string
  ownerName: string
  contact: RequestContact | null
  /** When the contact stopped emails about this request from an email's unsubscribe link. */
  contactUnsubscribedAt?: number
}

/**
 * Who hears about a request's stages: its member, unless they made the change themselves, or else its contact, unless
 * they unsubscribed from this request. The member's own account switch is checked by the caller, which can look it up.
 */
export function stageEmailRecipient(request: StageEmailRequest, actorId: string | undefined): StageEmailRecipient | undefined {
  if (request.ownerUserId) {
    if (request.ownerUserId === actorId) return undefined
    return { kind: 'member', userId: request.ownerUserId, email: request.ownerEmail, name: request.ownerName }
  }
  if (!request.contact || request.contactUnsubscribedAt !== undefined) return undefined
  return { kind: 'contact', email: request.contact.email, name: request.contact.name }
}

/**
 * The stage emails a set of copy moves sends: one per request and stage, counting every copy that arrived there, in the
 * order the requests first appear. Moves into a stage without an email send nothing.
 */
export function stageEmailsForMoves<Request extends { id: string }>(moves: { request: Request; to: string; count: number }[]) {
  const emails = new Map<string, { request: Request; stage: StageEmail; count: number }>()
  for (const { request, to, count } of moves) {
    const stage = stageEmailForStatus(to)
    if (!stage || count < 1) continue
    const key = `${request.id}\u0000${stage}`
    const existing = emails.get(key)
    emails.set(key, { request, stage, count: (existing?.count ?? 0) + count })
  }
  return [...emails.values()]
}
