import { createFileRoute } from '@tanstack/react-router'
import { appleAppSiteAssociationResponse } from '../server/mobileAssociations'

export const Route = createFileRoute('/.well-known/apple-app-site-association')({
  server: { handlers: { GET: () => appleAppSiteAssociationResponse() } },
})
