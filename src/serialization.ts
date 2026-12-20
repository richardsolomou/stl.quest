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
