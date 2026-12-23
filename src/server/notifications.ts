import { brandedEmailParts, workspaceEmailDelivery, type EmailDelivery } from '../adapters/email'
import type { SmtpEmailConfig } from '../core/auth'
import {
  EMAIL_LOGO_CID,
  EMAIL_LOGO_SETTING,
  EMAIL_SENDER_SETTING,
  EMAIL_TEMPLATES_SETTING,
  WORKSPACE_SMTP_SETTING,
  type EmailBranding,
  type EmailLogo,
  type EmailSender,
  type EmailTemplateKind,
  type EmailTemplates,
} from '../core/email'
import { messagesFor, type Locale } from '../core/i18n'
import { inviteEmail, requestConfirmationEmail, stageEmailMessage, webhookSwitchedOffEmail } from '../core/notifications'
import { stageEmailTemplate } from '../core/stageEmails'
import { trackingPath, unsubscribeApiPath, unsubscribePath } from '../core/tracking'
import type { Notifier, Repository, StageEmailDelivery, Telemetry } from '../core/types'
import { decryptSetting, type EncryptedSetting } from './integrations'
import { serverMessages } from './locale'
import { logger } from './logger'
import { activeTelemetry, withServerSpan } from './optionalTelemetry'

export async function readEmailBranding(repository: Pick<Repository, 'getSetting'>): Promise<EmailBranding> {
  const [logo, sender, templates] = await Promise.all([
    repository.getSetting<EmailLogo>(EMAIL_LOGO_SETTING),
    repository.getSetting<EmailSender>(EMAIL_SENDER_SETTING),
    repository.getSetting<EmailTemplates>(EMAIL_TEMPLATES_SETTING),
  ])
  return { logo, sender, templates }
}

/** `relayed` is true when the mail leaves through the hosted service's shared address rather than the workspace's own server. */
export type WorkspaceMailer = { delivery: EmailDelivery; relayed: boolean; ownServer: boolean }

export async function readWorkspaceSmtp(repository: Pick<Repository, 'getSetting'>) {
  const stored = await repository.getSetting<EncryptedSetting>(WORKSPACE_SMTP_SETTING)
  return stored && decryptSetting<SmtpEmailConfig>(stored)
}

/** Workspace emails go out when the deployment can send or the workspace brings its own mail server. */
export async function workspaceEmailConfigured(deploymentConfigured: boolean, repository?: Pick<Repository, 'getSetting'>) {
  return deploymentConfigured || (repository !== undefined && (await repository.getSetting(WORKSPACE_SMTP_SETTING)) !== undefined)
}

/** Custom templates only leave through the workspace's own mail server, never a shared sending address. */
export function mailerTemplate(mailer: WorkspaceMailer, branding: EmailBranding, kind: EmailTemplateKind) {
  return mailer.ownServer ? branding.templates?.[kind] : undefined
}

/** Written in the inviter's language, the only one known before the recipient has an account. */
export async function sendInviteEmail(
  mailer: WorkspaceMailer,
  branding: EmailBranding,
  invite: { to: string; workspaceName: string; url: string },
) {
  const { logoSrc, ...parts } = brandedEmailParts(branding, mailer.relayed)
  const template = mailerTemplate(mailer, branding, 'invite')
  await mailer.delivery.send({
    to: invite.to,
    ...brandedMessage(
      inviteEmail({ t: serverMessages().email, workspaceName: invite.workspaceName, logoSrc, url: invite.url, template }),
      parts,
    ),
  })
}

/** Written in the language the visitor used the public form in, the only one known for a contact. */
export async function sendRequestConfirmationEmail(
  mailer: WorkspaceMailer,
  branding: EmailBranding,
  confirmation: { to: string; workspaceName: string; url: string },
) {
  const { logoSrc, ...parts } = brandedEmailParts(branding, mailer.relayed)
  await mailer.delivery.send({
    to: confirmation.to,
    ...brandedMessage(
      requestConfirmationEmail({
        t: serverMessages().email,
        workspaceName: confirmation.workspaceName,
        logoSrc,
        url: confirmation.url,
      }),
      parts,
    ),
  })
}

/**
 * Emails every owner and admin, each in their own language, that STL Quest switched a webhook endpoint off. One
 * recipient's failure leaves the others' mail alone; returns how many were sent.
 */
export async function sendWebhookSwitchedOffEmails(input: {
  mailer: WorkspaceMailer | undefined
  branding: EmailBranding
  workspaceName: string
  admins: { email: string; locale?: Locale }[]
  endpointUrl: string
  settingsUrl?: string
  onError: (error: unknown) => void
}) {
  if (!input.mailer) return 0
  const { mailer } = input
  const { logoSrc, ...parts } = brandedEmailParts(input.branding, mailer.relayed)
  let sent = 0
  for (const admin of input.admins) {
    const email = webhookSwitchedOffEmail({
      t: messagesFor(admin.locale).email,
      workspaceName: input.workspaceName,
      logoSrc,
      endpointUrl: input.endpointUrl,
      url: input.settingsUrl,
    })
    try {
      await mailer.delivery.send({ to: admin.email, ...brandedMessage(email, parts) })
      sent += 1
    } catch (error) {
      input.onError(error)
    }
  }
  return sent
}

/** A custom template may leave the logo out, and an unused inline image shows up as a stray attachment. */
function brandedMessage<Email extends { html: string }>(
  email: Email,
  { attachments, ...headers }: Omit<ReturnType<typeof brandedEmailParts>, 'logoSrc'>,
) {
  return { ...email, ...headers, attachments: email.html.includes(`cid:${EMAIL_LOGO_CID}`) ? attachments : undefined }
}

export async function workspaceMailer(
  repository: Pick<Repository, 'getSetting'>,
  deployment: EmailDelivery | undefined,
  hosted: boolean,
): Promise<WorkspaceMailer | undefined> {
  const own = await readWorkspaceSmtp(repository)
  if (own) return { delivery: measuredEmail(workspaceEmailDelivery(own, hosted), 'workspace'), relayed: false, ownServer: true }
  return deployment && { delivery: deployment, relayed: hosted, ownServer: false }
}

const EMAIL_SPAN = 'email.send'

/** Measures each email by the server that carries it: the deployment's or a workspace's own. An address or subject is never recorded. */
export function measuredEmail<Delivery extends EmailDelivery | undefined>(
  delivery: Delivery,
  server: 'deployment' | 'workspace',
): Delivery {
  if (!delivery) return delivery
  const send: EmailDelivery['send'] = async (message) => {
    let outcome = 'error'
    const startedAt = performance.now()
    try {
      await withServerSpan(EMAIL_SPAN, () => delivery.send(message), { attributes: { server } })
      outcome = 'success'
    } finally {
      activeTelemetry()?.count('email.sent', { server, outcome })
      activeTelemetry()?.duration('email.duration', performance.now() - startedAt, { server })
    }
  }
  return { ...delivery, send }
}

export type DeliveryTracker = ReturnType<typeof deliveryTracker>

/** Keeps fire-and-forget deliveries reachable so shutdown can wait for them. */
export function deliveryTracker() {
  const pending = new Set<Promise<void>>()
  return {
    track(delivery: Promise<void>) {
      pending.add(delivery)
      void delivery.finally(() => pending.delete(delivery))
      return delivery
    },
    /** Resolves false when deliveries are still running at the deadline. */
    async drain(timeoutMs: number) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs)
      })
      try {
        return await Promise.race([Promise.allSettled(pending).then(() => true), deadline])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export function emailNotifier(options: {
  mailer: () => Promise<WorkspaceMailer | undefined>
  telemetry: Telemetry
  workspaceId: string
  workspaceName: () => Promise<string>
  branding: () => Promise<EmailBranding>
  appUrl: () => string | undefined
  deliveries: DeliveryTracker
  /** A member's chosen language; undefined sends English. */
  recipientLocale: (userId: string) => Promise<Locale | undefined>
  /** The token of the link that stops a contact's emails about one request, signed for the address it was sent to. */
  unsubscribeToken: (requestId: string, email: string) => string
}): Notifier {
  const deliver = async ({ stage, request, count, recipient, actorId }: StageEmailDelivery, url: string | undefined) => {
    try {
      const mailer = await options.mailer()
      if (!url || !mailer) return
      const branding = await options.branding()
      const { logoSrc, ...parts } = brandedEmailParts(branding, mailer.relayed)
      const origin = url.replace(/\/+$/, '')
      const trackingUrl = `${origin}${trackingPath(request.trackingToken)}`
      const unsubscribeToken = recipient.kind === 'contact' ? options.unsubscribeToken(request.id, recipient.email) : undefined
      const unsubscribeUrl = unsubscribeToken ? `${origin}${unsubscribePath(unsubscribeToken)}` : undefined
      const localeUser = recipient.kind === 'member' ? recipient.userId : actorId
      const email = stageEmailMessage({
        t: messagesFor(localeUser ? await options.recipientLocale(localeUser) : undefined).email,
        stage,
        workspaceName: await options.workspaceName(),
        logoSrc,
        name: recipient.name,
        request,
        count,
        trackingUrl,
        link: recipient.kind === 'member' ? url : trackingUrl,
        unsubscribeUrl,
        template: mailerTemplate(mailer, branding, stageEmailTemplate(stage)),
      })
      await mailer.delivery.send({
        to: recipient.email,
        ...brandedMessage(email, parts),
        // RFC 8058: a mail client's own unsubscribe button posts to the same link, without opening it.
        headers: unsubscribeToken
          ? {
              'List-Unsubscribe': `<${origin}${unsubscribeApiPath(unsubscribeToken)}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            }
          : undefined,
      })
      options.telemetry.capture(actorId ?? 'server', 'stage_email_sent', { stage })
    } catch (error) {
      logger.warn({ err: error, event: 'stage_email_failed', workspace_id: options.workspaceId, stage }, 'could not send a stage email')
      options.telemetry.exception(error, { event: 'stage_email_failed', stage })
    }
  }
  // A bulk move emails many requesters at once, and mail servers refuse past a few connections, so they go one at a time.
  let sending = Promise.resolve()
  return {
    canSend: async () => false,
    printsReady: async () => undefined,
    canEmail: async () => {
      if ((await options.mailer()) === undefined) return false
      if (options.appUrl() !== undefined) return true
      // Outside a request, such as the automatic archive, only BETTER_AUTH_URL gives the links their address.
      logger.warn({ event: 'stage_email_without_url', workspace_id: options.workspaceId }, 'stage emails need BETTER_AUTH_URL here')
      return false
    },
    stageEmail: (email) => {
      const url = options.appUrl()
      sending = sending.then(() => deliver(email, url))
      return options.deliveries.track(sending)
    },
  }
}
