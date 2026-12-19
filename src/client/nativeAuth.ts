import type { SocialAuthProvider } from '../core/auth'
import type { NativeAuthRequest } from '../contracts/nativeAuth'
import type { NativeAuthSessionMessage } from '../contracts/nativeBridge'
import { authClient } from './authClient'
import { postNative } from './nativeBridge'

/** Asks the server to start the provider's sign-in for a shell, and returns the provider's address, or null when it refused. */
export async function startNativeAuth(body: NativeAuthRequest & { provider: SocialAuthProvider; requestSignUp?: boolean }) {
  const { data } = await authClient.$fetch<{ url: string }>('/native-auth-token/start', { method: 'POST', body })
  return data?.url ?? null
}

/**
 * Hands a provider's sign-in, or a link to the signed-in account, to the shell's system browser, since providers refuse an
 * embedded web view. False in an ordinary browser and in a shell without the capability, including Apple in a shell built
 * before it: the caller then starts the web redirect itself.
 *
 * That redirect cannot finish Apple in such a shell, which opens Apple's address in the system browser, away from the
 * state cookie its web view holds. Every shell released to a store announces `auth-session-apple`, since none shipped
 * before Apple did; a shell that ships `auth-session` without it must not reach a store.
 */
export function askShellForProvider({
  requestSignUp = false,
  ...request
}: Omit<NativeAuthSessionMessage, 'type' | 'requestSignUp'> & { requestSignUp?: boolean }) {
  const capability = request.provider === 'apple' ? 'auth-session-apple' : 'auth-session'
  return postNative(capability, { type: 'auth-session', ...request, requestSignUp })
}
