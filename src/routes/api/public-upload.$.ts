import { createFileRoute } from '@tanstack/react-router'
import { handlePublicUpload } from '../../server/publicUploads'
import { withRequestContext } from '../../server/requestContext'

const handle = ({ request }: { request: Request }) => withRequestContext(request, () => handlePublicUpload(request))

export const Route = createFileRoute('/api/public-upload/$')({
  server: {
    handlers: {
      OPTIONS: handle,
      POST: handle,
      HEAD: handle,
      PATCH: handle,
      DELETE: handle,
    },
  },
})
