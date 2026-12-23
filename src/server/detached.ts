import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Runs work in the context this module loaded in, before any request. Work a request happens to start but that outlives it,
 * such as a timer or an opened workspace, would otherwise keep that request's person, session, and trace.
 */
export const detached = AsyncLocalStorage.snapshot()
