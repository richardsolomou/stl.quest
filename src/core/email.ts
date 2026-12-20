export const EMAIL_LOGO_SETTING = 'email-logo'
export const EMAIL_LOGO_CID = 'workspace-logo'
export const EMAIL_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/gif'] as const
export const MAX_EMAIL_LOGO_BYTES = 256 * 1024
export const EMAIL_SENDER_SETTING = 'email-sender'
export const MAX_EMAIL_SENDER_NAME_LENGTH = 64
export const MAX_EMAIL_ADDRESS_LENGTH = 254
export const WORKSPACE_SMTP_SETTING = 'emailSmtpEncrypted'
/** Submission ports a hosted workspace's own mail server may use; anything else is not a mail submission service. */
export const HOSTED_SMTP_PORTS = [465, 587, 2525] as const
export const EMAIL_TEMPLATES_SETTING = 'email-templates'
export const MAX_EMAIL_TEMPLATE_SUBJECT_LENGTH = 200
export const MAX_EMAIL_TEMPLATE_HTML_LENGTH = 100_000
/** A placeholder can expand to the whole list of ready prints, so this and the listed prints limit bound how large one email can grow. */
export const MAX_EMAIL_TEMPLATE_PLACEHOLDERS = 50

export type EmailLogoType = (typeof EMAIL_LOGO_TYPES)[number]
/** Stored as base64 so the logo travels inside the settings JSON and the email itself. */
export type EmailLogo = { contentType: EmailLogoType; data: string }
export type EmailSender = { name?: string; replyTo?: string }
export type EmailBranding = { logo?: EmailLogo; sender?: EmailSender; templates?: EmailTemplates }

export type EmailContent = {
  workspaceName: string
  /** `cid:` when sending, a data URL in the settings preview. */
  logoSrc?: string
  subject: string
  intro: string
  items?: string[]
  action?: { label: string; url: string }
  note: string
  /** The closing line naming who sent the email, in the recipient's language. */
  footer: string
  /** A link below the footer that stops these emails, for recipients without an account to turn them off in. */
  unsubscribe?: { label: string; url: string }
  /** Raw markup for the header and list, used only to lay out the default custom template around its placeholders. */
  brandHtml?: string
  itemsHtml?: string
}

export type EmailTemplate = { subject: string; html: string }
export type EmailPlaceholder = 'name' | 'workspace' | 'prints' | 'link' | 'logo' | 'trackingLink' | 'stage'

/** Every stage email offers the print-ready email's placeholders, plus the request's tracking link and the stage's name. */
const stagePlaceholders = ['name', 'workspace', 'prints', 'link', 'logo', 'trackingLink', 'stage'] as const

export const emailTemplateKinds = [
  { id: 'request-received', placeholders: stagePlaceholders },
  { id: 'request-printing', placeholders: stagePlaceholders },
  { id: 'request-finishing', placeholders: stagePlaceholders },
  { id: 'print-ready', placeholders: stagePlaceholders },
  { id: 'request-archived', placeholders: stagePlaceholders },
  { id: 'invite', placeholders: ['workspace', 'link', 'logo'] },
] as const satisfies readonly { id: string; placeholders: readonly EmailPlaceholder[] }[]

export type EmailTemplateKind = (typeof emailTemplateKinds)[number]['id']
export type EmailTemplates = Partial<Record<EmailTemplateKind, EmailTemplate>>

/** Each placeholder has a plain form for the subject and an escaped form for the HTML body. */
export type PlaceholderValue = { text: string; html: string }
/** Exactly the placeholders a kind of email offers, so the registry and each email's values cannot drift apart. */
export type EmailPlaceholders<Kind extends EmailTemplateKind> = Record<
  Extract<(typeof emailTemplateKinds)[number], { id: Kind }>['placeholders'][number],
  PlaceholderValue
>

export function isEmailLogoType(value: string): value is EmailLogoType {
  return EMAIL_LOGO_TYPES.includes(value as EmailLogoType)
}

export function emailLogoDataUrl(logo: EmailLogo) {
  return `data:${logo.contentType};base64,${logo.data}`
}

/** Mail relayed through the hosted service's shared address names the relay, so a workspace cannot pose as another sender. */
export function senderDisplayName(name: string | undefined, relayed: boolean) {
  if (!name) return undefined
  return relayed ? `${name} via STL Quest` : name
}

/** How the From header reads: a display name replaces the one in the configured sender but keeps its address. */
export function fromHeader(displayName: string | undefined, configuredFrom: string | undefined) {
  if (!displayName || !configuredFrom) return displayName ?? configuredFrom
  return `${displayName} <${/<([^<>]+)>\s*$/.exec(configuredFrom)?.[1] ?? configuredFrom}>`
}

export function hostedSmtpPortAllowed(port: number) {
  return HOSTED_SMTP_PORTS.includes(port as (typeof HOSTED_SMTP_PORTS)[number])
}

export function renderEmail(content: EmailContent) {
  return { subject: content.subject, text: emailText(content), html: emailHtml(content) }
}

function emailText(content: EmailContent) {
  return [
    content.intro,
    ...(content.items?.length ? ['', ...content.items.map((item) => `- ${item}`)] : []),
    ...(content.action ? ['', `${content.action.label}: ${content.action.url}`] : []),
    '',
    content.note,
    '',
    content.footer,
    ...(content.unsubscribe ? [`${content.unsubscribe.label}: ${content.unsubscribe.url}`] : []),
  ].join('\n')
}

const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"

export function brandHtml(workspaceName: string, logoSrc?: string) {
  const name = escapeHtml(workspaceName)
  return logoSrc
    ? `<img src="${escapeHtml(logoSrc)}" alt="${name}" style="display:block;width:auto;height:auto;max-width:100%;max-height:48px;border:0">`
    : `<span style="${font};font-size:20px;font-weight:600;color:#15171c">${name}</span>`
}

export function itemsHtml(items: string[]) {
  return items.length
    ? `<ul style="margin:0 0 20px;padding:0 0 0 20px;${font};font-size:15px;line-height:24px;color:#15171c">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
    : ''
}

export function plainPlaceholder(value: string) {
  return { text: value, html: escapeHtml(value) }
}

const placeholderPattern = /\{\{\s*(\w+)\s*\}\}/g

export function emailTemplatePlaceholderCount(template: EmailTemplate) {
  return [template.subject, template.html].reduce((count, source) => count + (source.match(placeholderPattern)?.length ?? 0), 0)
}

/** Fills `{{name}}` placeholders up to the limit, leaving the rest and unknown ones as written; the subject stays on one line. */
export function fillEmailTemplate(template: EmailTemplate, placeholders: Partial<Record<string, PlaceholderValue>>) {
  let remaining = MAX_EMAIL_TEMPLATE_PLACEHOLDERS
  const fill = (source: string, form: 'text' | 'html') =>
    source.replace(placeholderPattern, (match, key: string) => (remaining-- > 0 ? placeholders[key]?.[form] : undefined) ?? match)
  return { subject: fill(template.subject, 'text').replace(/\s*[\r\n]+\s*/g, ' '), html: fill(template.html, 'html') }
}

function emailHtml(content: EmailContent) {
  const brand = content.brandHtml ?? brandHtml(content.workspaceName, content.logoSrc)
  const items = content.itemsHtml ?? itemsHtml(content.items ?? [])
  const action = content.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr><td style="border-radius:6px;background:#e89a3c"><a href="${escapeHtml(content.action.url)}" style="display:inline-block;padding:12px 20px;${font};font-size:15px;font-weight:600;color:#15171c;text-decoration:none">${escapeHtml(content.action.label)}</a></td></tr></table>`
    : ''
  return [
    '<!doctype html>',
    `<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(content.subject)}</title></head>`,
    '<body style="margin:0;padding:0;background:#f3f1ec">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f1ec"><tr><td align="center" style="padding:32px 16px">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e2ded3;border-radius:8px">',
    `<tr><td style="padding:24px 32px;border-bottom:2px solid #4fa8b8">${brand}</td></tr>`,
    '<tr><td style="padding:28px 32px 12px">',
    `<p style="margin:0 0 20px;${font};font-size:15px;line-height:24px;color:#15171c">${escapeHtml(content.intro)}</p>`,
    items,
    action,
    `<p style="margin:0 0 16px;${font};font-size:13px;line-height:20px;color:#5f645c">${escapeHtml(content.note)}</p>`,
    '</td></tr></table>',
    `<p style="margin:16px 0 0;${font};font-size:12px;line-height:18px;color:#8a8e86">${escapeHtml(content.footer)}</p>`,
    content.unsubscribe ? unsubscribeHtml(content.unsubscribe) : '',
    '</td></tr></table></body></html>',
  ].join('')
}

/** The unsubscribe line, which the standard layout puts under the footer and a custom template gets appended. */
export function unsubscribeHtml(unsubscribe: { label: string; url: string }) {
  return `<p style="margin:8px 0 0;${font};font-size:12px;line-height:18px;color:#8a8e86"><a href="${escapeHtml(unsubscribe.url)}" style="color:#5f645c">${escapeHtml(unsubscribe.label)}</a></p>`
}

/**
 * A custom template's HTML with the unsubscribe line added before the body closes, or at the end without one, so no
 * template can leave out a recipient's way to stop the emails.
 */
export function withUnsubscribeHtml(html: string, unsubscribe: { label: string; url: string }) {
  const line = unsubscribeHtml(unsubscribe)
  const closing = html.toLowerCase().lastIndexOf('</body>')
  return closing === -1 ? `${html}${line}` : `${html.slice(0, closing)}${line}${html.slice(closing)}`
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
}

/** Whether a trimmed address is shaped like one and fits; the server checks it fully on save. */
export function plausibleEmailAddress(address: string) {
  return address.length <= MAX_EMAIL_ADDRESS_LENGTH && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
}

/** A reply-to address that can be stored: empty, or shaped like an address. The server checks it fully on save. */
export function plausibleReplyTo(value: string) {
  const address = value.trim()
  return address === '' || plausibleEmailAddress(address)
}

/** A sender name that can be stored: one line, within the length a From header allows here. */
export function validSenderName(value: string) {
  const name = value.trim()
  return name.length <= MAX_EMAIL_SENDER_NAME_LENGTH && !/[\r\n]/.test(name)
}
