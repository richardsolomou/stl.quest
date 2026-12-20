import { createFileRoute } from '@tanstack/react-router'
import { AuthTicket } from '../client/components/AuthTicket'
import { AuthBrand } from '../client/components/Brand'
import { useI18n } from '../client/i18n'
import { NATIVE_AUTH_RETURN_ERROR } from '../contracts/nativeAuth'

/**
 * Where the system browser lands once the provider has answered a sign-in the app started. The real app takes this address
 * before it loads, through the iOS authentication session's https callback or an Android Auth Tab, and collects the sign-in
 * itself. A browser that shows the page anyway, such as one that fell back from an Auth Tab, only learns to go back to the
 * app. The address holds the attempt's completion code, which collects nothing without the attempt token and verifier only
 * the app holds; analytics never start here.
 */
export const Route = createFileRoute('/native-auth/return')({
  validateSearch: (search: Record<string, unknown>) => ({ refused: Boolean(search[NATIVE_AUTH_RETURN_ERROR]) || undefined }),
  component: NativeAuthReturnPage,
})

function NativeAuthReturnPage() {
  const copy = useI18n().t.auth.native
  const { refused } = Route.useSearch()
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex w-full max-w-[440px] flex-col gap-8">
        <AuthBrand />
        {refused ? (
          <AuthTicket title={copy.failed} description={copy.failedDescription} />
        ) : (
          <AuthTicket title={copy.returning} description={copy.returningDescription} />
        )}
      </div>
    </main>
  )
}
