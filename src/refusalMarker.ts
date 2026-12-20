/**
 * Marks a server-function call from a bundle that decodes `requestRefusalAdapter` (`src/serialization.ts`). A tab opened
 * before the adapter shipped cannot decode it and would show a decoding error, so the server sends refusals as one only
 * to calls with this. It has no framework imports, so `rpc()` can read it without pulling in the router.
 */
export const REFUSAL_HEADER = 'x-stlquest-refusals'

export function withRefusals(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers)
  headers.set(REFUSAL_HEADER, '1')
  return { ...init, headers }
}

export function decodesRefusals(request: Request | undefined) {
  return request?.headers.get(REFUSAL_HEADER) === '1'
}
