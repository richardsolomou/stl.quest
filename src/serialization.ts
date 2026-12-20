import { createSerializationAdapter } from '@tanstack/react-router'
import { RequestRefusal } from './core/error'

// Start sends a server function's error with only its message, so a refusal's status would arrive as a bare `Error`.
// This adapter runs ahead of Start's own error handling and keeps it a `RequestRefusal` on the client.
export const requestRefusalAdapter = createSerializationAdapter({
  key: 'stlquest/RequestRefusal',
  test: (value): value is RequestRefusal => value instanceof RequestRefusal,
  toSerializable: (refusal) => ({ message: refusal.message, status: refusal.status }),
  fromSerializable: ({ message, status }) => new RequestRefusal(message, status),
})

/**
 * Marks a server-function call from a bundle that decodes `requestRefusalAdapter`. A tab opened before the adapter
 * shipped cannot decode it and would show a decoding error, so the server sends refusals as one only to calls with this.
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
