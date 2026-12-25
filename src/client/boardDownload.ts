import { appPath } from '../basePath'
import { postNative } from './nativeBridge'

/** Enough of a print to address the assets stored for it. */
export type RequestAssets = { id: string; updatedAt: number }

// The asset routes cache for a year against a URL keyed only by the request id, and a print's model can be
// replaced, so every link carries the timestamp that moves whenever the stored file does.
function versioned(path: string, request: RequestAssets, params: Record<string, string> = {}) {
  return `${appPath(path)}?${new URLSearchParams({ ...params, v: String(request.updatedAt) }).toString()}`
}

/** Build the file-download URL for one or more requests. A single print downloads
 *  its model directly; several download a batch archive. */
export function requestDownloadHref(requests: RequestAssets[]): string {
  if (requests.length === 1) return versioned(`/api/files/${requests[0].id}`, requests[0])
  return appPath(`/api/files/batch?${new URLSearchParams(requests.map(({ id }) => ['id', id])).toString()}`)
}

/** The mesh a viewer shows: the simplified preview, or the full mesh, which for a CAD model is the STL tessellated from it. */
export function requestModelHref(request: RequestAssets, preview: boolean) {
  return versioned(`/api/files/${request.id}`, request, preview ? { inline: '1', preview: '1' } : { inline: '1', mesh: '1' })
}

/** Downloads the STL tessellated from a CAD model. */
export function requestMeshDownloadHref(request: RequestAssets) {
  return versioned(`/api/files/${request.id}`, request, { mesh: '1' })
}

/** A retry asks under a fresh URL, so the browser does not answer it from the failed attempt. */
export function requestThumbnailHref(request: RequestAssets, retry = 0) {
  return versioned(`/api/thumbs/${request.id}`, request, retry ? { retry: String(retry) } : {})
}

export function requestCoverHref(request: RequestAssets) {
  return versioned(`/api/source-images/${request.id}`, request)
}

/**
 * Hands the download of `href` to the app shell when it runs its own; false where the browser downloads it. Opening the file
 * inside such a shell would have the server send it twice.
 */
export function downloadInShell(href: string) {
  return postNative('download', { type: 'download', url: new URL(href, window.location.href).href })
}

/** Starts the download of `href`, as a click on a download link would. */
export function startDownload(href: string) {
  if (downloadInShell(href)) return
  const link = document.createElement('a')
  link.href = href
  link.download = ''
  // Firefox and Safari ignore a click on an anchor that is not in the document.
  document.body.append(link)
  link.click()
  link.remove()
}
