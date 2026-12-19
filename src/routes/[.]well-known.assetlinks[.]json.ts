import { createFileRoute } from '@tanstack/react-router'
import { androidAssetLinksResponse } from '../server/mobileAssociations'

export const Route = createFileRoute('/.well-known/assetlinks.json')({
  server: { handlers: { GET: () => androidAssetLinksResponse() } },
})
