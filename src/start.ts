import { createStart } from '@tanstack/react-start'
import { appPath } from './basePath'
import { withRefusals } from './refusalMarker'
import { requestRefusalAdapter } from './serialization'
import { csrf, requestTiming, securityHeadersMiddleware, serverFunctionIdentity, staleServerFunctions } from './server/middleware'

export const startInstance = createStart(() => ({
  requestMiddleware: [requestTiming, securityHeadersMiddleware, csrf, staleServerFunctions],
  functionMiddleware: [serverFunctionIdentity],
  serializationAdapters: [requestRefusalAdapter],
  // Start's server function URLs are root-relative build constants.
  serverFns: { fetch: (url, init) => fetch(typeof url === 'string' ? appPath(url) : url, withRefusals(init)) },
}))
