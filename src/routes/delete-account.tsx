import { createFileRoute, notFound } from '@tanstack/react-router'
import { landingHead, landingPage } from '../client/landing/discovery'
import { LegalPage } from '../client/landing/LegalPage'
import { sessionQuery } from '../client/queries'

/** The hosted service's public account deletion page, which app stores link to; a self-hosted install has none. */
export const Route = createFileRoute('/delete-account')({
  loader: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery())).hosted) throw notFound()
    return { page: landingPage('/delete-account') }
  },
  head: ({ loaderData }) => (loaderData ? landingHead(loaderData.page) : {}),
  component: () => <LegalPage policy="deletion" />,
})
