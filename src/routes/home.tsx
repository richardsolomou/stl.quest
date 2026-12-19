import { createFileRoute, redirect } from '@tanstack/react-router'
import { landingHead, landingPage } from '../client/landing/discovery'
import { HomePage } from '../client/landing/HomePage'
import { sessionQuery } from '../client/queries'

export const Route = createFileRoute('/home')({
  beforeLoad: async ({ context }) => {
    // The native app sells no plans, and this page lists their prices.
    const session = await context.queryClient.ensureQueryData(sessionQuery())
    if (!session.hosted || session.nativeApp) throw redirect({ to: '/' })
  },
  head: () => landingHead(landingPage('/')),
  component: HomePage,
})
