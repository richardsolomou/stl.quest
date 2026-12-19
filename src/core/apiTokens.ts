/** Every API token starts with this, so a leaked one is recognisable and never mistaken for another credential. */
export const API_TOKEN_PREFIX = 'stlq_api_'

/** A read token can only look; a write token can also change what the API lets it change. */
export const API_TOKEN_SCOPES = ['read', 'write'] as const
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

/** Whether a token of `scope` may do what `needed` names: a write token can also read. */
export function apiScopeAllows(scope: ApiTokenScope, needed: ApiTokenScope) {
  return scope === 'write' || needed === 'read'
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
