import { APP_URL, classifyNavigation } from './navigation'

/**
 * The page of the app a link that opened the app points at, or null to leave the app where it is. A cold start and a
 * link that arrives while the app runs both queue it, so it opens once the current page is ready, after a trip to the
 * background too. The native sign-in work handles its own callback links.
 */
export function appLinkTarget(url: string | null | undefined, appUrl = APP_URL) {
  if (!url) return null
  const decision = classifyNavigation(url, appUrl)
  return decision.kind === 'internal' ? decision.url : null
}
