import { describe, expect, it } from 'vitest'
import { MAX_USER_NAME_LENGTH } from './identity'
import { emailTemplateKinds, emailTemplatePlaceholderCount, MAX_EMAIL_TEMPLATE_PLACEHOLDERS } from './email'
import {
  defaultEmailTemplate,
  inviteEmail,
  notificationDestination,
  notificationPreferences,
  printReadyDestination,
  printReadyPush,
  readyPrintsByRequester,
  requestConfirmationEmail,
  stageEmailMessage,
} from './notifications'
import { stageEmails } from './stageEmails'
import { messagesFor } from './i18n'

const t = messagesFor('en').email

describe('notification preferences', () => {
  it('enables print-ready emails by default', () => {
    expect(notificationPreferences([])).toEqual({ 'print-ready': true })
  })

  it('applies a stored opt-out', () => {
    expect(notificationPreferences([{ kind: 'print-ready', enabled: false }])).toEqual({ 'print-ready': false })
  })

  it('ignores stored kinds that no longer exist', () => {
    expect(notificationPreferences([{ kind: 'retired-kind', enabled: false }])).toEqual({ 'print-ready': true })
  })
})

describe('ready prints by requester', () => {
  it('groups copies per requester and request', () => {
    const grouped = readyPrintsByRequester(
      [
        { requestId: 'a', name: 'Bracket', ownerUserId: 'alice', count: 1 },
        { requestId: 'a', name: 'Bracket', ownerUserId: 'alice', count: 2 },
        { requestId: 'b', name: 'Hinge', ownerUserId: 'bob', count: 1 },
      ],
      'admin',
    )
    expect(Object.fromEntries(grouped)).toEqual({ alice: [{ name: 'Bracket', count: 3 }], bob: [{ name: 'Hinge', count: 1 }] })
  })

  it('skips requests owned by whoever moved them', () => {
    expect(readyPrintsByRequester([{ requestId: 'a', name: 'Bracket', ownerUserId: 'admin', count: 1 }], 'admin').size).toBe(0)
  })
})

describe('stage emails', () => {
  const base = {
    t,
    workspaceName: 'Lab',
    name: 'Maya',
    request: { name: 'Bracket', quantity: 2 },
    count: 2,
    trackingUrl: 'https://print.example/track/token',
    link: 'https://print.example',
  }

  it('counts the ready copies of the request', () => {
    const email = stageEmailMessage({ ...base, stage: 'ready' })
    expect(email.text).toContain('- Bracket (2 copies)')
  })

  it('says how many of the request’s copies are ready while some are still to come', () => {
    const email = stageEmailMessage({ ...base, stage: 'ready', count: 1, request: { name: 'Bracket', quantity: 5 } })
    expect(email.text).toContain('- Bracket (1 of 5 copies)')
  })

  it('uses a singular subject for one ready copy', () => {
    expect(stageEmailMessage({ ...base, stage: 'ready', count: 1 }).subject).toBe('Your print is ready in Lab')
  })

  it('names the request in a stage subject', () => {
    expect(stageEmailMessage({ ...base, stage: 'printing' }).subject).toBe('Bracket is printing')
  })

  it.each(stageEmails.map(({ id }) => id))('links the tracking page from the %s email', (stage) => {
    const email = stageEmailMessage({ ...base, stage })
    expect(email.html).toContain('href="https://print.example/track/token"')
    expect(email.text).toContain('https://print.example/track/token')
  })

  it('escapes request names in the HTML body', () => {
    expect(stageEmailMessage({ ...base, stage: 'ready', request: { name: '<b>x</b>', quantity: 2 } }).html).not.toContain('<b>x</b>')
  })

  it('cuts an over-long requester name in a custom template', () => {
    const template = { subject: 'Ready', html: '{{name}}' }
    const email = stageEmailMessage({ ...base, stage: 'ready', name: 'a'.repeat(MAX_USER_NAME_LENGTH + 1), template })
    expect(email.html).toBe('a'.repeat(MAX_USER_NAME_LENGTH))
  })

  it('carries an unsubscribe link for a contact', () => {
    const email = stageEmailMessage({ ...base, stage: 'received', unsubscribeUrl: 'https://print.example/unsubscribe/x' })
    expect(email.text).toContain('Stop emails about this request: https://print.example/unsubscribe/x')
    expect(email.html).toContain('href="https://print.example/unsubscribe/x"')
  })

  it('tells a contact why they get the email', () => {
    const email = stageEmailMessage({ ...base, stage: 'received', unsubscribeUrl: 'https://print.example/unsubscribe/x' })
    expect(email.text).toContain('You get these emails because Lab took a print request from you.')
  })

  it('carries no unsubscribe link for a member, who has account settings', () => {
    expect(stageEmailMessage({ ...base, stage: 'received' }).text).not.toContain('Stop emails')
  })

  it('adds the unsubscribe link to a custom template that leaves it out', () => {
    const template = { subject: 'Hi', html: '<html><body><p>{{stage}}</p></body></html>' }
    const email = stageEmailMessage({ ...base, stage: 'printing', template, unsubscribeUrl: 'https://print.example/unsubscribe/x' })
    expect(email.html).toMatch(/<p>Printing<\/p>.*href="https:\/\/print\.example\/unsubscribe\/x".*<\/body>/s)
  })

  it('fills the tracking link and stage placeholders', () => {
    const template = { subject: '{{stage}}', html: '<a href="{{trackingLink}}">{{link}}</a>' }
    const email = stageEmailMessage({ ...base, stage: 'finishing', template })
    expect(email.subject).toBe('Finishing')
    expect(email.html).toBe('<a href="https://print.example/track/token">https://print.example</a>')
  })
})

describe('invite email', () => {
  it('names the workspace in the subject', () => {
    expect(inviteEmail({ t, workspaceName: 'Lab', url: 'https://print.example/invite/t' }).subject).toBe(
      'You are invited to Lab on STL Quest',
    )
  })

  it('includes the single-use link in the plain-text body', () => {
    expect(inviteEmail({ t, workspaceName: 'Lab', url: 'https://print.example/invite/t' }).text).toContain('https://print.example/invite/t')
  })
})

describe('request confirmation email', () => {
  it('names the workspace, with the link to confirm the request', () => {
    const message = requestConfirmationEmail({ t, workspaceName: 'Lab', url: 'https://print.example/confirm/token' })
    expect(message.subject).toBe('Confirm your print request to Lab')
    expect(message.text).toContain('Confirm your email so Lab can take your print request.')
    expect(message.text).toContain('https://print.example/confirm/token')
    expect(message.html).toContain('href="https://print.example/confirm/token"')
  })
})

describe('French emails', () => {
  const fr = messagesFor('fr').email

  const french = {
    t: fr,
    workspaceName: 'Lab',
    name: 'Maya',
    request: { name: 'Bracket', quantity: 2 },
    trackingUrl: 'https://print.example/track/token',
    link: 'https://print.example',
  }

  it('writes the print-ready subject in French', () => {
    expect(stageEmailMessage({ ...french, stage: 'ready', count: 2 }).subject).toBe('Vos impressions sont prêtes dans Lab')
  })

  it('treats a single copy as singular in French', () => {
    expect(stageEmailMessage({ ...french, stage: 'ready', count: 1, request: { name: 'Bracket', quantity: 1 } }).text).toContain(
      '- Bracket (1 copie)',
    )
  })

  it('writes the default template in French', () => {
    expect(defaultEmailTemplate('invite', fr).subject).toBe('Vous êtes invité à rejoindre {{workspace}} sur STL Quest')
  })
})

describe('custom email templates', () => {
  const template = { subject: 'Hi {{name}}', html: '<p>{{prints}} at <a href="{{link}}">{{workspace}}</a></p>' }
  const input = {
    t,
    stage: 'ready' as const,
    workspaceName: 'Lab',
    name: 'Maya',
    request: { name: 'Bracket', quantity: 2 },
    count: 2,
    trackingUrl: 'https://print.example/track/token',
    link: 'https://print.example',
  }

  it('replaces the subject', () => {
    expect(stageEmailMessage({ ...input, template }).subject).toBe('Hi Maya')
  })

  it('fills the HTML body', () => {
    expect(stageEmailMessage({ ...input, template }).html).toContain('<a href="https://print.example">Lab</a>')
  })

  it('keeps the standard plain-text part', () => {
    expect(stageEmailMessage({ ...input, template }).text).toBe(stageEmailMessage(input).text)
  })

  it('replaces the invitation subject', () => {
    const invite = { subject: 'Join {{workspace}}', html: '<a href="{{link}}">Join</a>' }
    expect(inviteEmail({ t, workspaceName: 'Lab', url: 'https://print.example/invite/t', template: invite }).subject).toBe('Join Lab')
  })

  it.each(stageEmails)('starts the $id email from a default that fills every placeholder', (stage) => {
    const standard = defaultEmailTemplate(stage.template, t)
    expect(stageEmailMessage({ ...input, stage: stage.id, template: standard }).html).not.toMatch(/\{\{\w+\}\}/)
  })

  it.each(stageEmails)('links the tracking page from the default $id template', (stage) => {
    expect(defaultEmailTemplate(stage.template, t).html).toContain('href="{{trackingLink}}"')
  })

  it('greets the requester by name in the default template', () => {
    expect(stageEmailMessage({ ...input, template: defaultEmailTemplate('print-ready', t) }).html).toContain('Hi Maya')
  })

  it.each(emailTemplateKinds.map((kind) => kind.id))('keeps the default %s template within the placeholder limit', (kind) => {
    expect(emailTemplatePlaceholderCount(defaultEmailTemplate(kind, t))).toBeLessThanOrEqual(MAX_EMAIL_TEMPLATE_PLACEHOLDERS)
  })

  it('starts the invitation from the standard subject', () => {
    expect(defaultEmailTemplate('invite', t).subject).toBe('You are invited to {{workspace}} on STL Quest')
  })

  it('links the invitation default template to the invite', () => {
    expect(defaultEmailTemplate('invite', t).html).toContain('href="{{link}}"')
  })

  it('starts from a default that fills every invitation placeholder', () => {
    expect(
      inviteEmail({ t, workspaceName: 'Lab', url: 'https://print.example/invite/t', template: defaultEmailTemplate('invite', t) }).html,
    ).not.toMatch(/\{\{\w+\}\}/)
  })

  it.each(stageEmails.map((stage) => stage.template))(
    'starts the %s template from a note that fits a requester without an account',
    (kind) => {
      const html = defaultEmailTemplate(kind, t).html
      expect(html).toContain('You get these emails because {{workspace}} took a print request from you.')
      expect(html).not.toContain('account settings')
    },
  )

  it('lists the ready prints in the default template', () => {
    expect(stageEmailMessage({ ...input, template: defaultEmailTemplate('print-ready', t) }).html).toContain('<li>Bracket (2 copies)</li>')
  })
})

describe('print ready push', () => {
  it('counts copies without naming a request', () => {
    const push = printReadyPush(messagesFor('en').server.push, [{ count: 2 }, { count: 1 }])

    expect(push).toEqual({ title: 'Your prints are ready', body: '3 copies of your requests are ready to collect.' })
  })

  it('speaks the recipient’s language', () => {
    expect(printReadyPush(messagesFor('fr').server.push, [{ count: 1 }]).title).toBe('Votre impression est prête')
    expect(printReadyPush(messagesFor('de').server.push, [{ count: 2 }])).toEqual({
      title: 'Ihre Drucke sind fertig',
      body: '2 Kopien Ihrer Anfragen liegen zur Abholung bereit.',
    })
  })
})

describe('notification destinations', () => {
  it('opens the workspace a print-ready notification names', () => {
    expect(notificationDestination(printReadyDestination('a1b2-c3'))).toEqual({ workspaceId: 'a1b2-c3' })
  })

  it.each([
    ['another site', 'https://example.com/?workspace=a1'],
    ['a protocol-relative link', '//example.com/?workspace=a1'],
    ['another page', '/settings?workspace=a1'],
    ['an extra parameter', '/?workspace=a1&next=https://example.com'],
    ['a workspace id with a path in it', '/?workspace=..%2Fadmin'],
    ['no workspace', '/?'],
    ['something that is not text', { workspace: 'a1' }],
  ])('refuses %s', (_name, path) => {
    expect(notificationDestination(path)).toBeUndefined()
  })
})
