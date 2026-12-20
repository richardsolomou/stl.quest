import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import { PENDING_AUTH_KEY, parsePendingNativeAuth, type PendingNativeAuth } from './nativeAuth'

/**
 * A file in the app's own container. Uninstalling removes it, but iOS keeps the Keychain, so an answer stored without it
 * was left by an earlier install and is never collected.
 */
const installMarker = () => new File(Paths.document, 'stlquest-install')

/** Keeps a provider's answer until the web view collects it, so a shell the system stops in between collects it later. */
export async function storeSignIn(pending: PendingNativeAuth) {
  const marker = installMarker()
  if (!marker.exists) marker.create()
  await SecureStore.setItemAsync(PENDING_AUTH_KEY, JSON.stringify(pending))
}

export const forgetSignIn = () => SecureStore.deleteItemAsync(PENDING_AUTH_KEY).catch(() => undefined)

/** The answer this install stored and nobody collected yet, or null; an earlier install's answer is dropped. */
export async function storedSignIn() {
  if (!installMarker().exists) {
    await forgetSignIn()
    return null
  }
  return parsePendingNativeAuth(await SecureStore.getItemAsync(PENDING_AUTH_KEY))
}
