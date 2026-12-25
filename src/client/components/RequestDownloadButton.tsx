import type { MouseEvent } from 'react'
import { usePostHog } from '@posthog/react'
import { useMutation } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { toast } from 'sonner'
import { Button, ButtonLink } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { errorMessage } from '../../core/error'
import type { Slicer } from '../../core/slicers'
import type { PublicPrintRequest } from '../../core/types'
import { createSlicerLink } from '../../server/fns'
import { downloadInShell, requestDownloadHref, requestMeshDownloadHref } from '../boardDownload'
import { isTessellatedFormat } from '../../core/assetKeys'
import { signalProductTourProgress } from '../productTour'
import { slicerFileUrl, usePrinterSlicer } from '../printerSlicer'
import { useI18n } from '../i18n'
import { AppLogo } from './AppLogo'
import { useWorkspaceSlug } from '../workspace'

export function RequestDownloadButton({ request, isAdmin }: { request: PublicPrintRequest; isAdmin: boolean }) {
  const { t } = useI18n()
  const posthog = usePostHog()
  const slicer = usePrinterSlicer(request.printer?.id, isAdmin)
  // A slicer cannot open a CAD model, so slicer actions take the STL tessellated from it, once there is one.
  const tessellated = isTessellatedFormat(request.modelFormat)
  const downloaded = (event: MouseEvent<HTMLAnchorElement>) => {
    if (downloadInShell(event.currentTarget.href)) event.preventDefault()
    posthog.capture('stl_downloaded', { print_type: request.printType })
    signalProductTourProgress('download')
  }
  const slicerDownload = slicer && !slicer.openUrl
  return (
    <>
      {slicer?.openUrl && (!tessellated || request.hasMesh) && (
        <OpenInSlicerButton request={request} slicer={slicer} openUrl={slicer.openUrl} />
      )}
      {slicerDownload && (!tessellated || request.hasMesh) && (
        <ButtonLink
          variant="outline"
          href={tessellated ? requestMeshDownloadHref(request) : requestDownloadHref([request])}
          download
          onClick={downloaded}
        >
          <AppLogo app={slicer.id} />
          {t.requests.slicer.download(slicer.name)}
        </ButtonLink>
      )}
      {(!slicerDownload || tessellated) && (
        <ButtonLink variant="outline" href={requestDownloadHref([request])} download onClick={downloaded}>
          {t.requests.downloadModel}
        </ButtonLink>
      )}
      {tessellated && request.hasMesh && !slicerDownload && (
        <ButtonLink variant="outline" href={requestMeshDownloadHref(request)} download onClick={downloaded}>
          {t.requests.downloadMesh}
        </ButtonLink>
      )}
    </>
  )
}

/** Hands the slicer a signed link to fetch the model itself, since it has no browser session. */
function OpenInSlicerButton({
  request,
  slicer,
  openUrl,
}: {
  request: PublicPrintRequest
  slicer: Slicer
  openUrl: (fileUrl: string) => string
}) {
  const { t } = useI18n()
  const workspaceSlug = useWorkspaceSlug()
  const callCreateLink = useServerFn(createSlicerLink)
  const open = useMutation({
    mutationFn: () => callCreateLink({ data: { workspaceSlug, requestId: request.id, slicer: slicer.id } }),
    onSuccess: ({ path }) => {
      window.location.href = openUrl(slicerFileUrl(path))
      toast(t.requests.slicer.opening(slicer.name), {
        description: request.modelFormat === '3mf' ? t.requests.slicer.opensProject : t.requests.slicer.opensModel,
      })
    },
    onError: (error) => toast.error(errorMessage(error, t.requests.slicer.failed)),
  })
  return (
    <Button type="button" variant="outline" disabled={open.isPending} onClick={() => open.mutate()}>
      {open.isPending ? <Spinner /> : <AppLogo app={slicer.id} />}
      {t.requests.slicer.open(slicer.name)}
    </Button>
  )
}
