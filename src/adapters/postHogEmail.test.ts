import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from './email'
import { postHogEmailDelivery } from './postHogEmail'
import { postHogEmailConfig } from './postHogEmailConfig'

const posthog = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn() }))

vi.mock('posthog-node', () => ({
  PostHog: class {
    emails = { send: posthog.send }
    constructor(...args: unknown[]) {
      posthog.create(...args)
    }
  },
}))

const environment = {
  POSTHOG_EMAIL_API_KEY: ' phs_test ',
  VITE_POSTHOG_PROJECT_TOKEN: 'phc_test',
  EMAIL_FROM: 'STL Quest <mail@example.com>',
}
const config = { secretKey: 'phs_test', projectToken: 'phc_test', from: 'STL Quest <mail@example.com>' }
const message: EmailMessage = { kind: 'invite', to: 'to@example.com', subject: 'Hello', text: 'Body', html: '<p>Body</p>' }

beforeEach(() => {
  vi.clearAllMocks()
  posthog.send.mockResolvedValue({ data: { id: 'message', replayed: false, warnings: [] }, error: null })
})

describe('postHogEmailConfig', () => {
  it('is undefined without an email key', () => {
    expect(postHogEmailConfig({ ...environment, POSTHOG_EMAIL_API_KEY: ' ' })).toBeUndefined()
  })

  it('reads the key, project token, and sender', () => {
    expect(postHogEmailConfig(environment)).toEqual(config)
  })

  it.each(['EMAIL_FROM', 'VITE_POSTHOG_PROJECT_TOKEN'])('requires %s with the key', (name) => {
    expect(() => postHogEmailConfig({ ...environment, [name]: '' })).toThrow(`${name} is required`)
  })
})

describe('postHogEmailDelivery', () => {
  it('sends the key to PostHog itself, never to the analytics proxy, and polls no flags with it', () => {
    postHogEmailDelivery(config)

    expect(posthog.create).toHaveBeenCalledWith('phc_test', {
      host: 'https://us.i.posthog.com',
      secretKey: 'phs_test',
      enableLocalEvaluation: false,
    })
  })

  it('sends the written email as sensitive and untracked', async () => {
    await postHogEmailDelivery(config).send(message)

    expect(posthog.send).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'invite',
        to: 'to@example.com',
        from: 'STL Quest <mail@example.com>',
        subject: 'Hello',
        text: 'Body',
        html: '<p>Body</p>',
        sensitive: true,
        tracking: false,
      }),
    )
  })

  it('shows the workspace name on the configured address', async () => {
    await postHogEmailDelivery(config).send({ ...message, fromName: 'Maya "3D", Ltd via STL Quest' })

    expect(posthog.send).toHaveBeenCalledWith(expect.objectContaining({ from: '"Maya \\"3D\\", Ltd via STL Quest" <mail@example.com>' }))
  })

  it('carries reply-to and unsubscribe headers', async () => {
    const headers = { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    await postHogEmailDelivery(config).send({ ...message, replyTo: 'shop@example.com', headers })

    expect(posthog.send).toHaveBeenCalledWith(expect.objectContaining({ replyTo: 'shop@example.com', headers }))
  })

  it('embeds an inline logo by its content id', async () => {
    const content = Buffer.from('logo')
    await postHogEmailDelivery(config).send({
      ...message,
      attachments: [{ filename: 'logo.png', content, contentType: 'image/png', cid: 'logo' }],
    })

    expect(posthog.send).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: [{ filename: 'logo.png', content, contentType: 'image/png', contentId: 'logo' }] }),
    )
  })

  it('rejects when PostHog refuses the email', async () => {
    const error = new Error('sender not verified')
    posthog.send.mockResolvedValue({ data: null, error })

    await expect(postHogEmailDelivery(config).send(message)).rejects.toBe(error)
  })
})
