import { describe, expect, it } from 'vitest'
import { emailTemplateKinds } from './email'
import { stageEmailForStatus, stageEmailRecipient, stageEmails, stageEmailSettings, stageEmailsForMoves } from './stageEmails'
import { workflow } from './workflow'

const memberRequest = { ownerUserId: 'maya', ownerEmail: 'maya@example.com', ownerName: 'Maya', contact: null }
const contactRequest = { ownerUserId: null, ownerEmail: '', ownerName: '', contact: { name: 'Casey', email: 'casey@example.com' } }

describe('stage email settings', () => {
  it('sends the received and ready emails by default', () => {
    expect(stageEmailSettings(undefined)).toEqual({ received: true, printing: false, finishing: false, ready: true, archived: false })
  })

  it('applies the stored switches over the defaults', () => {
    expect(stageEmailSettings({ ready: false, printing: true })).toMatchObject({ received: true, ready: false, printing: true })
  })

  it('ignores stored values that are not a known stage’s switch', () => {
    expect(stageEmailSettings({ ready: 'no', retired: true, received: null })).toEqual(stageEmailSettings(undefined))
  })
})

describe('stage emails', () => {
  it('give every stage a template kind', () => {
    const kinds = emailTemplateKinds.map(({ id }) => id)
    for (const { template } of stageEmails) expect(kinds).toContain(template)
  })

  it('keep the ready email’s template kind, so templates saved before the other stages still apply', () => {
    expect(stageEmails.find(({ id }) => id === 'ready')?.template).toBe('print-ready')
  })

  it('name statuses the workflow has', () => {
    const statuses = new Set<string>(workflow.statuses.map(({ id }) => id))
    const named = stageEmails.flatMap((stage) => ('status' in stage ? [stage.status] : []))
    expect(named.filter((status) => !statuses.has(status))).toEqual([])
    expect(named).toHaveLength(3)
  })

  it('send nothing for statuses before printing', () => {
    expect([stageEmailForStatus('todo'), stageEmailForStatus('up_next')]).toEqual([undefined, undefined])
  })
})

describe('stage email recipient', () => {
  it('is the member a request is for', () => {
    expect(stageEmailRecipient(memberRequest, 'admin')).toEqual({ kind: 'member', userId: 'maya', email: 'maya@example.com', name: 'Maya' })
  })

  it('is nobody when the member made the change', () => {
    expect(stageEmailRecipient(memberRequest, 'maya')).toBeUndefined()
  })

  it('is the contact of a request without a member', () => {
    expect(stageEmailRecipient(contactRequest, 'admin')).toEqual({ kind: 'contact', email: 'casey@example.com', name: 'Casey' })
  })

  it('is nobody once the contact unsubscribed', () => {
    expect(stageEmailRecipient({ ...contactRequest, contactUnsubscribedAt: 1 }, 'admin')).toBeUndefined()
  })

  it('is nobody while a public-form contact has not confirmed their address', () => {
    expect(stageEmailRecipient({ ...contactRequest, contactConfirmed: false }, 'admin')).toBeUndefined()
    expect(stageEmailRecipient({ ...contactRequest, contactConfirmed: true }, 'admin')).toEqual({
      kind: 'contact',
      email: 'casey@example.com',
      name: 'Casey',
    })
  })

  it('is nobody for a request with neither', () => {
    expect(stageEmailRecipient({ ...contactRequest, contact: null }, undefined)).toBeUndefined()
  })
})

describe('stage emails for moves', () => {
  const a = { id: 'a' }
  const b = { id: 'b' }

  it('sends one email per request and stage, counting every copy that arrived', () => {
    expect(
      stageEmailsForMoves([
        { request: a, to: 'in_progress', count: 2 },
        { request: b, to: 'done', count: 1 },
        { request: a, to: 'in_progress', count: 1 },
        { request: a, to: 'done', count: 1 },
      ]),
    ).toEqual([
      { request: a, stage: 'printing', count: 3 },
      { request: b, stage: 'ready', count: 1 },
      { request: a, stage: 'ready', count: 1 },
    ])
  })

  it('sends nothing for moves back to the queue', () => {
    expect(stageEmailsForMoves([{ request: a, to: 'todo', count: 1 }])).toEqual([])
  })
})
