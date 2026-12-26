import { PostHog } from 'posthog-node'
import { senderAddress, type EmailDelivery } from './email'

// VITE_POSTHOG_HOST may be an analytics proxy, which must never receive the secret key.
const POSTHOG_HOST = 'https://us.i.posthog.com'

export type PostHogEmailConfig = { secretKey: string; projectToken: string; from: string }

export function postHogEmailConfig(environment: NodeJS.ProcessEnv = process.env): PostHogEmailConfig | undefined {
  const secretKey = environment.POSTHOG_EMAIL_API_KEY?.trim()
  if (!secretKey) return undefined
  const projectToken = environment.VITE_POSTHOG_PROJECT_TOKEN?.trim()
  const from = environment.EMAIL_FROM?.trim()
  if (!projectToken) throw new Error('VITE_POSTHOG_PROJECT_TOKEN is required for PostHog email')
  if (!from) throw new Error('EMAIL_FROM is required for PostHog email')
  return { secretKey, projectToken, from }
}

export function postHogEmailDelivery(config: PostHogEmailConfig): EmailDelivery {
  // A key that may only send email cannot poll flag definitions, which local evaluation would try at startup.
  const posthog = new PostHog(config.projectToken, { host: POSTHOG_HOST, secretKey: config.secretKey, enableLocalEvaluation: false })
  return {
    async send({ kind, to, subject, text, html, attachments, fromName, replyTo, headers }) {
      const { error } = await posthog.emails.send({
        templateKey: kind,
        to,
        from: fromName ? `"${fromName.replace(/["\\]/g, '\\$&')}" <${senderAddress(config.from)}>` : config.from,
        subject,
        text,
        ...(html ? { html } : {}),
        replyTo,
        headers,
        attachments: attachments?.map(({ cid, ...file }) => ({ ...file, contentId: cid })),
        sensitive: true,
        // Tracking would file the send in product analytics under the recipient's address, which telemetry promises never to hold.
        tracking: false,
      })
      if (error) throw error
    },
  }
}
