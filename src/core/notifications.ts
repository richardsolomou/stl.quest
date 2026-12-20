import {
  brandHtml,
  fillEmailTemplate,
  itemsHtml,
  plainPlaceholder,
  renderEmail,
  type EmailPlaceholders,
  type EmailTemplate,
  type EmailTemplateKind,
  withUnsubscribeHtml,
} from './email'
import { boundedUserName } from './identity'
import type { Messages } from './i18n'
import { stageEmails, type StageEmail } from './stageEmails'

type EmailMessages = Messages['email']

export const notificationKinds = [
  {
    id: 'print-ready',
    enabledByDefault: true,
  },
] as const

export type NotificationKind = (typeof notificationKinds)[number]['id']
export type NotificationPreferences = Record<NotificationKind, boolean>

export function notificationPreferences(stored: { kind: string; enabled: boolean }[]): NotificationPreferences {
  const overrides = new Map(stored.map(({ kind, enabled }) => [kind, enabled]))
  return Object.fromEntries(
    notificationKinds.map((kind) => [kind.id, overrides.get(kind.id) ?? kind.enabledByDefault]),
  ) as NotificationPreferences
}

export type ReadyCopies = { requestId: string; count: number }
export type ReadyPrint = { requestId: string; name: string; ownerUserId: string; count: number }

/** Groups newly ready copies by requester, skipping requests the actor owns: they already know. */
export function readyPrintsByRequester(prints: ReadyPrint[], actorId: string) {
  const byRequester = new Map<string, Map<string, { name: string; count: number }>>()
  for (const print of prints) {
    if (print.count < 1 || print.ownerUserId === actorId) continue
    const items = byRequester.get(print.ownerUserId) ?? new Map<string, { name: string; count: number }>()
    const existing = items.get(print.requestId)
    items.set(print.requestId, { name: print.name, count: (existing?.count ?? 0) + print.count })
    byRequester.set(print.ownerUserId, items)
  }
  return new Map([...byRequester].map(([ownerUserId, items]) => [ownerUserId, [...items.values()]]))
}

/** Generic enough for a lock screen: it counts copies and names nothing a person typed. */
export function printReadyPush(t: Messages['server']['push'], prints: { count: number }[]) {
  const copies = prints.reduce((sum, print) => sum + print.count, 0)
  return { title: t.printReady.title(copies), body: t.printReady.body(copies) }
}

/** Where tapping a print-ready notification goes: the workspace the prints are in. */
export function printReadyDestination(workspaceId: string) {
  return `/?${new URLSearchParams({ workspace: workspaceId })}`
}

const DESTINATION_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * What a notification's destination opens, or undefined for anything this server does not write. The app checks every
 * destination before opening it, so a notification can only ever lead to a workspace the person still has to load.
 */
export function notificationDestination(path: unknown): { workspaceId: string } | undefined {
  if (typeof path !== 'string' || !path.startsWith('/?')) return undefined
  const search = new URLSearchParams(path.slice(2))
  const workspaceId = search.get('workspace')
  if ([...search.keys()].length !== 1 || !workspaceId || !DESTINATION_ID.test(workspaceId)) return undefined
  return { workspaceId }
}

/** A custom template replaces the subject and HTML; the plain-text part keeps the standard wording as a fallback. */
function withTemplate<Kind extends EmailTemplateKind>(
  rendered: ReturnType<typeof renderEmail>,
  template: EmailTemplate | undefined,
  placeholders: EmailPlaceholders<Kind>,
) {
  return template ? { ...rendered, ...fillEmailTemplate(template, placeholders) } : rendered
}

export type StageEmailContent = {
  t: EmailMessages
  stage: StageEmail
  workspaceName: string
  logoSrc?: string
  /** The recipient's name, the member's or the contact's. */
  name: string
  request: { name: string; quantity: number }
  /** How many of its copies are in Ready, which the ready email counts. */
  count: number
  /** The request's public tracking page. */
  trackingUrl: string
  /** Where `{{link}}` leads: the board for a member, the tracking page for a contact, who has no account to sign in to. */
  link: string
  /** Set for a contact, who has no account settings to turn the emails off in. */
  unsubscribeUrl?: string
  template?: EmailTemplate
}

/** The email a request's requester gets when it reaches a stage, linking its tracking page. */
export function stageEmailMessage(input: StageEmailContent) {
  const { t, stage, workspaceName } = input
  const request = input.request.name
  const { quantity } = input.request
  const items = [
    input.count < quantity ? t.printReady.partialItem(request, input.count, quantity) : t.printReady.item(request, input.count),
  ]
  const words =
    stage === 'ready'
      ? { subject: t.printReady.subject(input.count, workspaceName), intro: t.printReady.intro(input.count, workspaceName) }
      : { subject: t.stage[stage].subject(request, workspaceName), intro: t.stage[stage].intro(request, workspaceName) }
  const unsubscribe = input.unsubscribeUrl ? { label: t.stage.unsubscribe, url: input.unsubscribeUrl } : undefined
  const rendered = renderEmail({
    workspaceName,
    logoSrc: input.logoSrc,
    subject: words.subject,
    intro: words.intro,
    items: stage === 'ready' ? items : undefined,
    action: { label: t.stage.action, url: input.trackingUrl },
    note: unsubscribe ? t.stage.contactNote(workspaceName) : t.printReady.note,
    footer: t.footer(workspaceName),
    unsubscribe,
  })
  if (!input.template) return rendered
  const filled = fillEmailTemplate(input.template, {
    // Names stored before the limit existed can be longer, and the template may repeat this one.
    name: plainPlaceholder(boundedUserName(input.name)),
    workspace: plainPlaceholder(workspaceName),
    prints: { text: items.join(', '), html: itemsHtml(items) },
    link: plainPlaceholder(input.link),
    logo: { text: workspaceName, html: brandHtml(workspaceName, input.logoSrc) },
    trackingLink: plainPlaceholder(input.trackingUrl),
    stage: plainPlaceholder(t.stage.names[stage]),
  } satisfies EmailPlaceholders<'print-ready'>)
  return { ...rendered, subject: filled.subject, html: unsubscribe ? withUnsubscribeHtml(filled.html, unsubscribe) : filled.html }
}

export function inviteEmail(input: { t: EmailMessages; workspaceName: string; logoSrc?: string; url: string; template?: EmailTemplate }) {
  const { t } = input
  const rendered = renderEmail({
    workspaceName: input.workspaceName,
    logoSrc: input.logoSrc,
    subject: t.invite.subject(input.workspaceName),
    intro: t.invite.intro(input.workspaceName),
    action: { label: t.invite.action, url: input.url },
    note: t.invite.note,
    footer: t.footer(input.workspaceName),
  })
  return withTemplate<'invite'>(rendered, input.template, {
    workspace: plainPlaceholder(input.workspaceName),
    link: plainPlaceholder(input.url),
    logo: { text: input.workspaceName, html: brandHtml(input.workspaceName, input.logoSrc) },
  })
}

/**
 * Asks the contact of a request taken through the public form to confirm their address, in the language they used the
 * form in. It carries nothing the visitor typed, since anyone can make the application send it to any address.
 */
export function requestConfirmationEmail(input: { t: EmailMessages; workspaceName: string; logoSrc?: string; url: string }) {
  const { t } = input
  return renderEmail({
    workspaceName: input.workspaceName,
    logoSrc: input.logoSrc,
    subject: t.requestConfirmation.subject(input.workspaceName),
    intro: t.requestConfirmation.intro(input.workspaceName),
    action: { label: t.requestConfirmation.action, url: input.url },
    note: t.requestConfirmation.note,
    footer: t.footer(input.workspaceName),
  })
}

/**
 * Tells a workspace admin STL Quest switched an endpoint off. It names the endpoint by host and path only, since a
 * query string often carries a receiver's token. No custom template covers it: it is for admins, not requesters.
 */
export function webhookSwitchedOffEmail(input: {
  t: EmailMessages
  workspaceName: string
  logoSrc?: string
  endpointUrl: string
  url?: string
}) {
  const { t } = input
  const endpoint = new URL(input.endpointUrl)
  return renderEmail({
    workspaceName: input.workspaceName,
    logoSrc: input.logoSrc,
    subject: t.webhookSwitchedOff.subject(input.workspaceName),
    intro: t.webhookSwitchedOff.intro(input.workspaceName),
    items: [`${endpoint.host}${endpoint.pathname}`],
    action: input.url ? { label: t.webhookSwitchedOff.action, url: input.url } : undefined,
    note: t.webhookSwitchedOff.note,
    footer: t.footer(input.workspaceName),
  })
}

/**
 * The standard layout with placeholders in place and one tag per line, as a starting point for a custom template.
 * The standard emails and the default templates share their wording, so a new template starts from what recipients already get.
 */
export function defaultEmailTemplate(kind: EmailTemplateKind, t: EmailMessages): EmailTemplate {
  const { subject, html } = defaultTemplateMarkup(kind, t)
  return { subject, html: html.replaceAll('><', '>\n<') }
}

function defaultTemplateMarkup(kind: EmailTemplateKind, t: EmailMessages): EmailTemplate {
  const workspace = '{{workspace}}'
  const layout = { workspaceName: workspace, brandHtml: '{{logo}}', footer: t.footer(workspace) }
  if (kind === 'invite') {
    const subject = t.invite.subject(workspace)
    return {
      subject,
      html: renderEmail({
        ...layout,
        subject,
        intro: t.invite.intro(workspace),
        action: { label: t.invite.action, url: '{{link}}' },
        note: t.invite.note,
      }).html,
    }
  }
  const stage = stageEmails.find(({ template }) => template === kind)!.id
  const words =
    stage === 'ready'
      ? { subject: t.printReady.templateSubject(workspace), intro: t.printReady.templateIntro('{{name}}', workspace) }
      : { subject: t.stage[stage].templateSubject(workspace), intro: t.stage[stage].templateIntro('{{name}}', workspace) }
  return {
    subject: words.subject,
    html: renderEmail({
      ...layout,
      subject: words.subject,
      intro: words.intro,
      itemsHtml: '{{prints}}',
      action: { label: t.stage.action, url: '{{trackingLink}}' },
      note: t.stage.contactNote(workspace),
    }).html,
  }
}

export function mailServerTestEmail(input: { t: EmailMessages; workspaceName: string; logoSrc?: string }) {
  const { t } = input
  return renderEmail({
    workspaceName: input.workspaceName,
    logoSrc: input.logoSrc,
    subject: t.mailServerTest.subject(input.workspaceName),
    intro: t.mailServerTest.intro(input.workspaceName),
    note: t.mailServerTest.note,
    footer: t.footer(input.workspaceName),
  })
}
