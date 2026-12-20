import type { NativeAuthSessionMessage } from '../contracts/nativeBridge'
import { postNative } from './nativeBridge'

/**
 * Hands a provider's sign-in, or a link to the signed-in account, to the shell's system browser, since providers refuse an
 * embedded web view. False in an ordinary browser and in a shell without `verified-auth-session`: the caller then starts the
 * web redirect itself. The server offers no provider to such a shell, so that fallback only runs in a browser.
 */
export function askShellForProvider({
  requestSignUp = false,
  ...request
}: Omit<NativeAuthSessionMessage, 'type' | 'requestSignUp'> & { requestSignUp?: boolean }) {
  return postNative('verified-auth-session', { type: 'auth-session', ...request, requestSignUp })
}
