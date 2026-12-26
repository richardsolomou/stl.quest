// Server functions import this, so it stays free of posthog-node, which breaks the browser bundle they are compiled into.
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
