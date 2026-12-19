import { describe, expect, it } from 'vitest'
import { MAX_USER_NAME_LENGTH } from './identity'
import { emailTemplateKinds, emailTemplatePlaceholderCount, MAX_EMAIL_TEMPLATE_PLACEHOLDERS } from './email'
import {
  defaultEmailTemplate,
  inviteEmail,
  MAX_EMAIL_LISTED_PRINTS,
  notificationDestination,
  notificationPreferences,
  printReadyDestination,
  printReadyEmail,
  printReadyPush,
  readyPrintsByRequester,
  requestConfirmationEmail,
} from './notifications'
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

describe('print ready email', () => {
  it('lists each ready print with its copy count', () => {
    const email = printReadyEmail({ t, workspaceName: 'Lab', prints: [{ name: 'Bracket', count: 2 }], url: 'https://print.example' })
    expect(email.text).toContain('- Bracket (2 copies)')
  })

  it('uses a singular subject for one copy', () => {
    expect(printReadyEmail({ t, workspaceName: 'Lab', prints: [{ name: 'Bracket', count: 1 }] }).subject).toBe('Your print is ready in Lab')
  })

  it('escapes request names in the HTML body', () => {
    expect(printReadyEmail({ t, workspaceName: 'Lab', prints: [{ name: '<b>x</b>', count: 1 }] }).html).not.toContain('<b>x</b>')
  })

  it('counts the prints past the listed limit instead of naming them', () => {
    const prints = Array.from({ length: MAX_EMAIL_LISTED_PRINTS + 2 }, (_, index) => ({ name: `Part ${index}`, count: 1 }))
    expect(printReadyEmail({ t, workspaceName: 'Lab', prints }).text.split('\n').slice(-6, -4)).toEqual([
      `- Part ${MAX_EMAIL_LISTED_PRINTS - 1} (1 copy)`,
      '- and 2 more requests',
    ])
  })

  it('cuts an over-long requester name in a custom template', () => {
    const template = { subject: 'Ready', html: '{{name}}' }
    const email = printReadyEmail({
      t,
      workspaceName: 'Lab',
      name: 'a'.repeat(MAX_USER_NAME_LENGTH + 1),
      prints: [{ name: 'Bracket', count: 1 }],
      template,
    })
    expect(email.html).toBe('a'.repeat(MAX_USER_NAME_LENGTH))
  })

  it('names every print at the listed limit', () => {
    const prints = Array.from({ length: MAX_EMAIL_LISTED_PRINTS }, (_, index) => ({ name: `Part ${index}`, count: 1 }))
    expect(printReadyEmail({ t, workspaceName: 'Lab', prints }).text).not.toContain('more request')
  })

  it('counts a single print past the listed limit', () => {
    const prints = Array.from({ length: MAX_EMAIL_LISTED_PRINTS + 1 }, (_, index) => ({ name: `Part ${index}`, count: 1 }))
    expect(printReadyEmail({ t, workspaceName: 'Lab', prints }).text).toContain('- and 1 more request\n')
  })

  it('still counts every ready copy past the listed limit', () => {
    const prints = Array.from({ length: MAX_EMAIL_LISTED_PRINTS + 2 }, (_, index) => ({ name: `Part ${index}`, count: 1 }))
    expect(printReadyEmail({ t, workspaceName: 'Lab', prints }).text).toContain(`${MAX_EMAIL_LISTED_PRINTS + 2} copies of your requests`)
  })

  it('links back to the requests in the HTML body', () => {
    const email = printReadyEmail({ t, workspaceName: 'Lab', prints: [{ name: 'Bracket', count: 1 }], url: 'https://print.example' })
    expect(email.html).toContain('href="https://print.example"')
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
  const email = (requestName: string) =>
    requestConfirmationEmail({ t, workspaceName: 'Lab', requestName, url: 'https://print.example/confirm/token' })

  it('names the workspace and the request, with the link to confirm it', () => {
    const message = email('Wall hook')
    expect(message.subject).toContain('Lab')
    expect(message.text).toContain('Wall hook')
    expect(message.text).toContain('https://print.example/confirm/token')
    expect(message.html).toContain('href="https://print.example/confirm/token"')
  })

  it('escapes a request name the visitor chose', () => {
    expect(email('<img src=x onerror=alert(1)>').html).not.toContain('<img src=x')
  })
})

describe('French emails', () => {
  const fr = messagesFor('fr').email

  it('writes the print-ready subject in French', () => {
    expect(printReadyEmail({ t: fr, workspaceName: 'Lab', prints: [{ name: 'Bracket', count: 2 }] }).subject).toBe(
      'Vos impressions sont prêtes dans Lab',
    )
  })

  it('treats a single copy as singular in French', () => {
    expect(printReadyEmail({ t: fr, workspaceName: 'Lab', prints: [{ name: 'Bracket', count: 1 }] }).text).toContain('- Bracket (1 copie)')
  })

  it('writes the default template in French', () => {
    expect(defaultEmailTemplate('invite', fr).subject).toBe('Vous êtes invité à rejoindre {{workspace}} sur STL Quest')
  })
})

describe('custom email templates', () => {
  const template = { subject: 'Hi {{name}}', html: '<p>{{prints}} at <a href="{{link}}">{{workspace}}</a></p>' }
  const input = { t, workspaceName: 'Lab', name: 'Maya', prints: [{ name: 'Bracket', count: 2 }], url: 'https://print.example' }

  it('replaces the subject', () => {
    expect(printReadyEmail({ ...input, template }).subject).toBe('Hi Maya')
  })

  it('fills the HTML body', () => {
    expect(printReadyEmail({ ...input, template }).html).toContain('<a href="https://print.example">Lab</a>')
  })

  it('keeps the standard plain-text part', () => {
    expect(printReadyEmail({ ...input, template }).text).toBe(printReadyEmail(input).text)
  })

  it('replaces the invitation subject', () => {
    const invite = { subject: 'Join {{workspace}}', html: '<a href="{{link}}">Join</a>' }
    expect(inviteEmail({ t, workspaceName: 'Lab', url: 'https://print.example/invite/t', template: invite }).subject).toBe('Join Lab')
  })

  it('starts from a default that fills every print-ready placeholder', () => {
    expect(printReadyEmail({ ...input, template: defaultEmailTemplate('print-ready', t) }).html).not.toMatch(/\{\{\w+\}\}/)
  })

  it('greets the requester by name in the default template', () => {
    expect(printReadyEmail({ ...input, template: defaultEmailTemplate('print-ready', t) }).html).toContain('Hi Maya')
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

  it('lists the ready prints in the default template', () => {
    expect(printReadyEmail({ ...input, template: defaultEmailTemplate('print-ready', t) }).html).toContain('<li>Bracket (2 copies)</li>')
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
