/** Every API token starts with this, so a leaked one is recognisable and never mistaken for another credential. */
export const API_TOKEN_PREFIX = 'stlq_api_'
/**
 * A slicer worker's token starts with its own prefix. A release from before estimate tokens refuses it outright, so
 * rolling back never turns a worker's token into a read token, which that release's scope rule would make it.
 */
export const ESTIMATE_TOKEN_PREFIX = 'stlq_slicer_'

/**
 * A read token can only look; a write token can also change what the API lets it change. An estimate token is a slicer
 * worker's: it opens only the estimate-job endpoints, and nothing else opens them, so no other integration can post the
 * estimates that may price a quote, and a worker's token cannot read or change requests.
 */
export const API_TOKEN_SCOPES = ['read', 'write', 'estimate'] as const
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number]

export const MAX_API_TOKEN_NAME_LENGTH = 80
export const MAX_API_TOKENS = 20

/** A workspace API token as its settings list it: never its secret, which only its creation returns. */
export type ApiToken = {
  id: string
  name: string
  scope: ApiTokenScope
  createdAt: number
  createdBy: { id: string; name: string }
  lastUsedAt?: number
}

/**
 * Whether a token of `scope` may do what `needed` names: a write token can also read; an estimate token does only
 * estimates; any other scope does nothing.
 */
export function apiScopeAllows(scope: ApiTokenScope, needed: ApiTokenScope) {
  if (scope === 'estimate' || needed === 'estimate') return scope === needed
  return scope === 'write' || (scope === 'read' && needed === 'read')
}

/**
 * The scope `token` acts with, from the scope stored for it: none when the stored scope is not one this release knows,
 * such as one a later release added, or when the token's prefix names another kind of token.
 */
export function apiTokenScopeFor(token: string, stored: string): ApiTokenScope | undefined {
  const scope = API_TOKEN_SCOPES.find((known) => known === stored)
  return scope && token.startsWith(apiTokenPrefix(scope)) ? scope : undefined
}

/** The prefix a new token of `scope` starts with. */
export function apiTokenPrefix(scope: ApiTokenScope) {
  return scope === 'estimate' ? ESTIMATE_TOKEN_PREFIX : API_TOKEN_PREFIX
}

/** Whether `token` has an API token's prefix, of any scope. */
export function hasApiTokenPrefix(token: string) {
  return token.startsWith(API_TOKEN_PREFIX) || token.startsWith(ESTIMATE_TOKEN_PREFIX)
}

/** The trimmed name of a new token, or undefined when it is empty or too long. */
export function apiTokenName(name: string) {
  const trimmed = name.trim()
  return trimmed && trimmed.length <= MAX_API_TOKEN_NAME_LENGTH ? trimmed : undefined
}

/** Last use is written at most this often, so a busy token does not write to the database on every call. */
export const API_TOKEN_USE_RESOLUTION_MS = 60_000

/** Whether a call at `now` should record itself as the token's last use. */
export function apiTokenUseDue(lastUsedAt: number | undefined, now: number) {
  return lastUsedAt === undefined || now - lastUsedAt >= API_TOKEN_USE_RESOLUTION_MS
}
