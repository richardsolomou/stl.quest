import { guardedAgents, type OutboundAgents } from '../adapters/outbound'
import { storeAdapters, StoreRequestError } from '../adapters/stores'
import type { StoreProvider } from '../core/storeOrders'
import type { StoreConnectionRecord } from '../core/types'
import { hostedDeployment } from './hosted'
import { decryptSetting, encryptSetting, type EncryptedSetting } from './integrations'
import { publicUrl } from './origins'

/** Where a store sends a connection's paid orders, from the public origin so a TLS proxy's https survives. */
export function storeWebhookUrl(request: Request, provider: StoreProvider, connectionId: string) {
  return publicUrl(request, `/api/stores/${provider}/${connectionId}`)
}

let hostedAgents: OutboundAgents | undefined

/** How STL Quest reaches a store: on the hosted service only through agents that refuse private networks, as for storage. */
function storeAgents() {
  if (!hostedDeployment()) return undefined
  hostedAgents ??= guardedAgents()
  return hostedAgents
}

/** The credentials a connection keeps encrypted. */
export function storeCredentials(connection: Pick<StoreConnectionRecord, 'credentialsJson'>): unknown {
  return decryptSetting(JSON.parse(connection.credentialsJson) as EncryptedSetting)
}

/**
 * Sets up the store's webhook for a new connection and hands back what the connection keeps. A store that refuses
 * answers 400 with what it said, so the person connecting sees why.
 */
export function registerStore(
  request: Request,
  provider: StoreProvider,
  shop: string,
  credentials: unknown,
  refused: (detail: string) => string,
) {
  const adapter = storeAdapters[provider]
  return async (connectionId: string) => {
    try {
      const registered = await adapter.register(shop, credentials, storeWebhookUrl(request, provider, connectionId), storeAgents())
      return { credentialsJson: JSON.stringify(encryptSetting(registered.credentials ?? credentials)), webhookId: registered.webhookId }
    } catch (error) {
      if (error instanceof StoreRequestError) throw new Response(refused(error.message), { status: 400 })
      throw error
    }
  }
}

/** Removes a connection's webhook from its store. */
export async function unregisterStore(connection: StoreConnectionRecord) {
  if (!connection.webhookId) return
  await storeAdapters[connection.provider].unregister(connection.shop, storeCredentials(connection), connection.webhookId, storeAgents())
}
