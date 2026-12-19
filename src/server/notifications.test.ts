import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '../adapters/email'
import type { EmailBranding } from '../core/email'
import type { Locale } from '../core/i18n'
import type { StageEmailDelivery } from '../core/types'
import { encryptSetting } from './integrations'
import { withRequestLocale } from './locale'
import { deliveryTracker, emailNotifier, mailerTemplate, sendInviteEmail, workspaceEmailConfigured, workspaceMailer } from './notifications'

function notifier(send: () => Promise<void>, branding: EmailBranding = {}, relayed = false, ownServer = false, locale?: Locale) {
  const capture = vi.fn(async () => undefined)
  const exception = vi.fn(async () => undefined)
  const email = { send: vi.fn(send), verify: async () => undefined }
  const deliveries = deliveryTracker()
  return {
    email,
    capture,
    exception,
    deliveries,
    notifier: emailNotifier({
      mailer: async () => ({ delivery: email, relayed, ownServer }),
      telemetry: { capture, exception },
      workspaceId: 'workspace',
      workspaceName: async () => 'Print lab',
      branding: async () => branding,
      appUrl: () => 'https://print.example',
      deliveries,
      recipientLocale: async () => locale,
      unsubscribeToken: (requestId, address) => `${requestId}.${address}`,
    }),
  }
}

const member = { kind: 'member' as const, userId: 'requester', email: 'owner@example.com', name: 'Maya' }
const contact = { kind: 'contact' as const, email: 'guest@example.com', name: 'Sam' }
const stageDelivery = (overrides: Partial<StageEmailDelivery> = {}): StageEmailDelivery => ({
  stage: 'ready',
  request: { id: 'request-1', name: 'Bracket', trackingToken: 'token', quantity: 2 },
  count: 2,
  recipient: member,
  ...overrides,
})

describe('stage email notifier', () => {
  it('emails the requester the request’s tracking link', async () => {
    const { email, notifier: sender } = notifier(async () => undefined)
    await sender.stageEmail(stageDelivery())
    expect(email.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.com',
        subject: 'Your prints are ready in Print lab',
        text: expect.stringContaining('https://print.example/track/token'),
      }),
    )
  })

  it('emails a contact a signed unsubscribe link and the one-click headers', async () => {
    const { email, notifier: sender } = notifier(async () => undefined)
    await sender.stageEmail(stageDelivery({ stage: 'received', recipient: contact }))
    expect(email.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'guest@example.com',
        text: expect.stringContaining('https://print.example/unsubscribe/request-1.guest%40example.com'),
        headers: {
          'List-Unsubscribe': '<https://print.example/api/unsubscribe/request-1.guest%40example.com>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
    )
  })

  it('sends a member no unsubscribe headers, since their account settings stop the emails', async () => {
    const { email, notifier: sender } = notifier(async () => undefined)
    await sender.stageEmail(stageDelivery({ stage: 'received' }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ headers: undefined }))
  })

  it('writes a contact’s email in the language of the member who moved the request', async () => {
    const { email, notifier: sender } = notifier(async () => undefined, {}, false, false, 'de')
    await sender.stageEmail(stageDelivery({ recipient: contact, actorId: 'admin' }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringMatching(/fertig/) }))
  })

  it('keeps the unsubscribe link in a contact’s custom template', async () => {
    const template = { subject: 'Printing', html: '<html><body><p>{{stage}}</p></body></html>' }
    const { email, notifier: sender } = notifier(async () => undefined, { templates: { 'request-printing': template } }, false, true)
    await sender.stageEmail(stageDelivery({ stage: 'printing', recipient: contact }))
    expect(email.send).toHaveBeenCalledWith(
      expect.objectContaining({ html: expect.stringContaining('href="https://print.example/unsubscribe/request-1.guest%40example.com"') }),
    )
  })

  it('sends nothing without an app address to link to', async () => {
    const send = vi.fn(async () => undefined)
    const sender = emailNotifier({
      mailer: async () => ({ delivery: { send, verify: async () => undefined }, relayed: false, ownServer: false }),
      telemetry: { capture: async () => undefined, exception: async () => undefined },
      workspaceId: 'workspace',
      workspaceName: async () => 'Print lab',
      branding: async () => ({}),
      appUrl: () => undefined,
      deliveries: deliveryTracker(),
      recipientLocale: async () => undefined,
      unsubscribeToken: () => 'token',
    })
    await sender.stageEmail(stageDelivery())
    expect(send).not.toHaveBeenCalled()
  })

  it('writes the email in the requester’s chosen language', async () => {
    const { email, notifier: sender } = notifier(async () => undefined, {}, false, false, 'fr')
    await sender.stageEmail(stageDelivery())
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Vos impressions sont prêtes dans Print lab' }))
  })

  it('embeds the workspace logo inline', async () => {
    const { email, notifier: sender } = notifier(async () => undefined, { logo: { contentType: 'image/png', data: 'AAAA' } })
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(
      expect.objectContaining({
        html: expect.stringContaining('src="cid:workspace-logo"'),
        attachments: [{ filename: 'logo.png', content: Buffer.from('AAAA', 'base64'), contentType: 'image/png', cid: 'workspace-logo' }],
      }),
    )
  })

  it('sends from the workspace sender name with its reply-to address', async () => {
    const { email, notifier: sender } = notifier(async () => undefined, { sender: { name: 'Atelier', replyTo: 'shop@example.com' } })
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ fromName: 'Atelier', replyTo: 'shop@example.com' }))
  })

  it('names STL Quest as the relay on the hosted service', async () => {
    const { email, notifier: sender } = notifier(async () => undefined, { sender: { name: 'Atelier' } }, true)
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ fromName: 'Atelier via STL Quest' }))
  })

  it('uses the custom template when sending through the workspace mail server', async () => {
    const template = { subject: 'Ready, {{name}}', html: '<p>{{prints}}</p>' }
    const { email, notifier: sender } = notifier(async () => undefined, { templates: { 'print-ready': template } }, false, true)
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Ready, Maya' }))
  })

  it('leaves the logo out when a custom template does not show it', async () => {
    const branding = {
      logo: { contentType: 'image/png' as const, data: 'AAAA' },
      templates: { 'print-ready': { subject: 'Ready', html: '<p>{{prints}}</p>' } },
    }
    const { email, notifier: sender } = notifier(async () => undefined, branding, false, true)
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ attachments: undefined }))
  })

  it('ignores a custom template when the mail goes through the shared server', async () => {
    const template = { subject: 'Ready, {{name}}', html: '<p>{{prints}}</p>' }
    const { email, notifier: sender } = notifier(async () => undefined, { templates: { 'print-ready': template } }, true, false)
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Your print is ready in Print lab' }))
  })

  it('skips the email when the workspace cannot send any', async () => {
    const branding = vi.fn(async () => ({}))
    const sender = emailNotifier({
      mailer: async () => undefined,
      telemetry: { capture: async () => undefined, exception: async () => undefined },
      workspaceId: 'workspace',
      workspaceName: async () => 'Print lab',
      branding,
      appUrl: () => undefined,
      deliveries: deliveryTracker(),
      recipientLocale: async () => undefined,
      unsubscribeToken: () => 'token',
    })
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(branding).not.toHaveBeenCalled()
  })

  it('keeps the server sender when the workspace has none', async () => {
    const { email, notifier: sender } = notifier(async () => undefined)
    await sender.stageEmail(stageDelivery({ count: 1 }))
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ fromName: undefined, replyTo: undefined }))
  })

  it('records an anonymous success event under whoever made the change', async () => {
    const { capture, notifier: sender } = notifier(async () => undefined)
    await sender.stageEmail(stageDelivery({ actorId: 'admin' }))
    await sender.stageEmail(stageDelivery())
    expect(capture.mock.calls).toEqual([
      ['admin', 'stage_email_sent', { stage: 'ready' }],
      ['server', 'stage_email_sent', { stage: 'ready' }],
    ])
  })

  it('reports delivery failures without recording success', async () => {
    const failure = new Error('smtp down')
    const {
      capture,
      exception,
      notifier: sender,
    } = notifier(async () => {
      throw failure
    })
    await expect(sender.stageEmail(stageDelivery({ count: 1 }))).resolves.toBeUndefined()
    expect(capture).not.toHaveBeenCalled()
    expect(exception).toHaveBeenCalledWith(failure, { event: 'stage_email_failed', stage: 'ready' })
  })

  it('sends one email at a time, so a bulk move stays within the mail server’s connection limit', async () => {
    let release = () => undefined as void
    const { email, notifier: sender } = notifier(async () => await new Promise<void>((resolve) => (release = resolve)))
    const first = sender.stageEmail(stageDelivery())
    const second = sender.stageEmail(stageDelivery({ stage: 'received', recipient: contact }))
    await vi.waitFor(() => expect(email.send).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(email.send).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(email.send).toHaveBeenCalledTimes(2))
    release()
    await Promise.all([first, second])
  })

  it('lets shutdown wait for an email that is still sending', async () => {
    const { capture, deliveries, notifier: sender } = notifier(async () => await new Promise((resolve) => setTimeout(resolve, 20)))
    void sender.stageEmail(stageDelivery({ count: 1 }))
    await deliveries.drain(1_000)
    expect(capture).toHaveBeenCalled()
  })

  it('stops waiting for a stalled email at the shutdown deadline', async () => {
    const { deliveries, notifier: sender } = notifier(async () => await new Promise(() => undefined))
    void sender.stageEmail(stageDelivery({ count: 1 }))
    await expect(deliveries.drain(10)).resolves.toBe(false)
  })
})

describe('stage email availability', () => {
  const options = {
    telemetry: { capture: async () => undefined, exception: async () => undefined },
    workspaceId: 'workspace',
    workspaceName: async () => 'Print lab',
    branding: async () => ({}),
    appUrl: () => 'https://print.example',
    deliveries: deliveryTracker(),
    recipientLocale: async () => undefined,
    unsubscribeToken: () => 'token',
  }
  const mailer = { delivery: { send: async () => undefined, verify: async () => undefined }, relayed: false, ownServer: false }

  it('can email with a mailer and an app address', async () => {
    await expect(emailNotifier({ ...options, mailer: async () => mailer }).canEmail()).resolves.toBe(true)
  })

  it('cannot email without a mailer', async () => {
    await expect(emailNotifier({ ...options, mailer: async () => undefined }).canEmail()).resolves.toBe(false)
  })

  it('cannot email without an app address to link to', async () => {
    await expect(emailNotifier({ ...options, appUrl: () => undefined, mailer: async () => mailer }).canEmail()).resolves.toBe(false)
  })

  it('leaves grouped ready notifications to push', async () => {
    await expect(emailNotifier({ ...options, mailer: async () => mailer }).canSend()).resolves.toBe(false)
  })
})

describe('workspace mailer', () => {
  beforeEach(() => vi.stubEnv('INTEGRATIONS_ENCRYPTION_KEY', crypto.randomBytes(32).toString('base64url')))
  afterEach(() => vi.unstubAllEnvs())
  const deployment = { send: async () => undefined, verify: async () => undefined }
  const smtp = { from: 'shop@example.com', host: 'smtp.example.com', port: 587, secure: false }
  const settings = (stored: Record<string, unknown>) => ({ getSetting: async <T>(key: string) => stored[key] as T | undefined })

  it('relays through the hosted service when the workspace has no mail server', async () => {
    expect(await workspaceMailer(settings({}), deployment, true)).toEqual({ delivery: deployment, relayed: true, ownServer: false })
  })

  it('sends directly from a self-hosted server', async () => {
    expect((await workspaceMailer(settings({}), deployment, false))?.relayed).toBe(false)
  })

  it('uses the workspace mail server instead of the deployment', async () => {
    const mailer = await workspaceMailer(settings({ emailSmtpEncrypted: encryptSetting(smtp) }), deployment, true)
    expect(mailer).toMatchObject({ relayed: false })
  })

  it('does not reuse the deployment delivery for a workspace mail server', async () => {
    const mailer = await workspaceMailer(settings({ emailSmtpEncrypted: encryptSetting(smtp) }), deployment, true)
    expect(mailer?.delivery).not.toBe(deployment)
  })

  it('keeps a hosted workspace mail server off the hosting network', async () => {
    const mailer = await workspaceMailer(settings({ emailSmtpEncrypted: encryptSetting({ ...smtp, host: 'localhost' }) }), deployment, true)
    await expect(mailer!.delivery.verify()).rejects.toThrow('public internet address')
  })

  it('has nothing to send with when neither is configured', async () => {
    expect(await workspaceMailer(settings({}), undefined, true)).toBeUndefined()
  })
})

describe('workspace email availability', () => {
  const settings = (stored: Record<string, unknown>) => ({ getSetting: async <T>(key: string) => stored[key] as T | undefined })

  it('is available when the deployment can send', async () => {
    expect(await workspaceEmailConfigured(true, settings({}))).toBe(true)
  })

  it('is available when the workspace brings its own mail server', async () => {
    expect(await workspaceEmailConfigured(false, settings({ emailSmtpEncrypted: { version: 1 } }))).toBe(true)
  })

  it('is unavailable when neither can send', async () => {
    expect(await workspaceEmailConfigured(false, settings({}))).toBe(false)
  })
})

describe('mailer templates', () => {
  const delivery = { send: async () => undefined, verify: async () => undefined }
  const invite = { subject: 'Join {{workspace}}', html: '<p>{{link}}</p>' }

  it('uses the custom invitation template through the workspace mail server', () => {
    expect(mailerTemplate({ delivery, relayed: false, ownServer: true }, { templates: { invite } }, 'invite')).toBe(invite)
  })

  it('never sends a custom template through a shared mail server', () => {
    expect(mailerTemplate({ delivery, relayed: true, ownServer: false }, { templates: { invite } }, 'invite')).toBeUndefined()
  })

  it('never sends a custom template through a self-hosted deployment mail server', () => {
    expect(mailerTemplate({ delivery, relayed: false, ownServer: false }, { templates: { invite } }, 'invite')).toBeUndefined()
  })
})

describe('invitation emails', () => {
  const invite = { subject: 'Join {{workspace}}', html: '<p>{{link}}</p>' }
  const recipient = { to: 'maya@example.com', workspaceName: 'Lab', url: 'https://print.example/invite/t' }
  const logo = { contentType: 'image/png' as const, data: 'AAAA' }
  const sent = async (ownServer: boolean, branding: EmailBranding = { templates: { invite } }) => {
    const send = vi.fn(async (_message: EmailMessage) => undefined)
    await sendInviteEmail({ delivery: { send, verify: async () => undefined }, relayed: false, ownServer }, branding, recipient)
    return send.mock.calls[0][0]
  }

  it('writes the standard invitation in the inviter’s language', async () => {
    const french = new Request('http://localhost', { headers: { 'accept-language': 'fr' } })
    expect((await withRequestLocale(french, () => sent(false))).subject).toBe('Vous êtes invité à rejoindre Lab sur STL Quest')
  })

  it('uses the custom template through the workspace mail server', async () => {
    expect((await sent(true)).subject).toBe('Join Lab')
  })

  it('keeps the standard invitation through a deployment mail server', async () => {
    expect((await sent(false)).subject).toBe('You are invited to Lab on STL Quest')
  })

  it('attaches the logo a custom template shows', async () => {
    const shown = { subject: 'Join', html: '<p>{{logo}}</p>' }
    expect((await sent(true, { logo, templates: { invite: shown } })).attachments).toHaveLength(1)
  })

  it('leaves the logo out when a custom template does not show it', async () => {
    expect((await sent(true, { logo, templates: { invite } })).attachments).toBeUndefined()
  })
})
