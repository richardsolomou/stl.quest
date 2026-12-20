import * as AppIntegrity from '@expo/app-integrity'
import { requireOptionalNativeModule } from 'expo'
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import { Platform } from 'react-native'
import { supportsVerifiedAuth, type VerifiedAuthDevice } from './verifiedAuth'

/** The SecureStore key of the App Attest key this install registered with the server. */
const APP_ATTEST_KEY = 'stlquest.native-auth.app-attest-key'

/** The Android module in `mobile/modules/stlquest-auth-tab`; absent on iOS. */
const authTab = requireOptionalNativeModule<{
  isSupported(): boolean
  openAsync(url: string, host: string, path: string): Promise<string | null>
}>('STLQuestAuthTab')

function authTabSupported() {
  try {
    return authTab?.isSupported() ?? false
  } catch {
    return false
  }
}

/** Whether this shell runs the verified provider sign-in, fixed for the life of the process. */
export const VERIFIED_AUTH = supportsVerifiedAuth({
  platform: Platform.OS,
  version: Platform.Version,
  appAttest: Platform.OS === 'ios' && AppIntegrity.isSupported,
  authTab: Platform.OS === 'android' && authTabSupported(),
})

/** Opens the provider and waits for the verified return; never a Custom Tab or custom-scheme fallback. */
async function open(url: string, returnUrl: URL) {
  if (Platform.OS === 'android') {
    if (!authTab) throw new Error('Auth Tab is unavailable')
    return await authTab.openAsync(url, returnUrl.host, returnUrl.pathname)
  }
  // From iOS 17.4, `preferUniversalLinks` makes the session answer only on this https host and path, which the
  // `webcredentials` association ties to this app.
  const result = await WebBrowser.openAuthSessionAsync(url, returnUrl.href, { preferUniversalLinks: true })
  return result.type === 'success' ? result.url : null
}

const common = {
  randomBytes: (count: number) => Crypto.getRandomBytes(count),
  sha256: async (value: string) =>
    new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(value))),
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  open,
}

export const verifiedAuthDevice: VerifiedAuthDevice =
  Platform.OS === 'ios'
    ? {
        ...common,
        platform: 'ios',
        appAttest: {
          storedKey: () => SecureStore.getItemAsync(APP_ATTEST_KEY),
          storeKey: (keyId) => (keyId ? SecureStore.setItemAsync(APP_ATTEST_KEY, keyId) : SecureStore.deleteItemAsync(APP_ATTEST_KEY)),
          generateKey: () => AppIntegrity.generateKeyAsync(),
          attestKey: (keyId, challenge) => AppIntegrity.attestKeyAsync(keyId, challenge),
          generateAssertion: (keyId, clientData) => AppIntegrity.generateAssertionAsync(keyId, clientData),
        },
      }
    : {
        ...common,
        platform: 'android',
        playIntegrity: {
          prepare: (cloudProjectNumber) => AppIntegrity.prepareIntegrityTokenProviderAsync(cloudProjectNumber),
          request: (requestHash) => AppIntegrity.requestIntegrityCheckAsync(requestHash),
        },
      }
