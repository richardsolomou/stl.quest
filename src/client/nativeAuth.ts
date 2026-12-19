import type { SocialAuthProvider } from '../core/auth'
import type { NativeAuthRequest } from '../contracts/nativeAuth'
import { authClient } from './authClient'

/** Asks the server to start the provider's sign-in for a shell, and returns the provider's address, or null when it refused. */
export async function startNativeAuth(body: NativeAuthRequest & { provider: SocialAuthProvider; requestSignUp?: boolean }) {
  const { data } = await authClient.$fetch<{ url: string }>('/native-auth-token/start', { method: 'POST', body })
  return data?.url ?? null
}
