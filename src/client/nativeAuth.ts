import type { SocialAuthProvider } from '../core/auth'
import { nativeLinkNext } from '../contracts/nativeAuth'
import type { NativeAuthSessionMessage } from '../contracts/nativeBridge'
import { authClient } from './authClient'
import { postNative, supportsNative } from './nativeBridge'

/**
 * Hands a provider's sign-in to the shell's system browser, since providers refuse an embedded web view. False in an
 * ordinary browser and in a shell without `verified-auth-session`: the caller then starts the web redirect itself. The server offers no provider to such a shell, so that fallback only runs in a browser.
 */
export function askShellForProvider({
  requestSignUp = false,
  ...request
}: Omit<NativeAuthSessionMessage, 'type' | 'requestSignUp'> & { requestSignUp?: boolean }) {
  return postNative('verified-auth-session', { type: 'auth-session', ...request, requestSignUp })
}

/**
 * Asks the shell to link `provider` to the account signed in now. The server records that account first, so a provider that
 * answers after the person switched accounts is not linked to the other one. False where the caller starts the web redirect
 * itself, as `askShellForProvider`; throws when the server records nothing, and then nothing was asked of the shell.
 */
export async function askShellToLink(provider: SocialAuthProvider, next: string) {
  if (!supportsNative('verified-auth-session')) return false
  const { data, error } = await authClient.$fetch<{ intent: string }>('/native-auth-token/link', { method: 'POST', body: { provider } })
  if (!data) throw new Error(error?.message)
  return askShellForProvider({ action: 'link', provider, next: nativeLinkNext(next, data.intent) })
}
