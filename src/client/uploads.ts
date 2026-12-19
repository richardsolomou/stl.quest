import { defaultOptions, Upload } from 'tus-js-client'
import { appPath } from '../basePath'

export type UploadProgress = { sent: number; total: number }

export type UploadFileOptions = {
  /** Where the tus server listens; members upload to `/api/upload`. */
  endpoint?: string
  /** Sent with every request of the upload, such as a public form's token. */
  headers?: Record<string, string>
  /** Sent to the server as tus metadata; `acceptUpload` requires `filename`. */
  metadata?: Record<string, string>
  onProgress?: (progress: UploadProgress) => void
  /** Aborting cancels the upload and deletes it on the server, so it stops counting against the owner's limits. */
  signal?: AbortSignal
  /** Identifies the upload to resume; tus-js-client's default uses the file's name, type, size, and modification time. */
  fingerprint?: (file: File) => Promise<string>
  /** Whether a request that answered `status` may be retried; tus-js-client's own rules still apply. */
  shouldRetry?: (status: number | undefined) => boolean
}

// Proxies in front of the app, such as Cloudflare's, cap request bodies at 100 MB, and a smaller chunk loses less on a retry.
const chunkSize = 32 * 1024 * 1024

/**
 * Uploads `file` to `endpoint`, `/api/upload` by default, resuming an earlier interrupted upload of the same file. Resolves with the upload's URL,
 * whose last segment is its id; rejects with an `AbortError` when `signal` aborts, or with tus-js-client's error, whose
 * `originalResponse` carries the server's status and message, or with the browser's read error when the file was moved or
 * changed on disk after it was picked. A failed upload is deleted, so retrying starts it over.
 */
export async function uploadFile(
  file: File,
  { endpoint = '/api/upload', headers, metadata = {}, onProgress, signal, fingerprint, shouldRetry }: UploadFileOptions = {},
) {
  if (signal?.aborted) throw abortError()
  const upload = new Upload(file, {
    endpoint: appPath(endpoint),
    ...(headers ? { headers } : {}),
    metadata: { filename: file.name, filetype: file.type, ...metadata },
    chunkSize,
    retryDelays: [0, 1_000, 3_000, 5_000],
    removeFingerprintOnSuccess: true,
    ...(fingerprint ? { fingerprint } : {}),
    ...(shouldRetry
      ? {
          onShouldRetry: (error, attempt, options) =>
            shouldRetry(error.originalResponse?.getStatus()) && defaultOptions.onShouldRetry?.(error, attempt, options) === true,
        }
      : {}),
    onProgress: (sent, total) => onProgress?.({ sent, total }),
  })

  let rejectAbort!: (reason: unknown) => void
  const aborted = new Promise<never>((_resolve, reject) => (rejectAbort = reject))
  const abort = () => {
    rejectAbort(abortError())
    // Deleting on the server is best effort; the caller has already been told the upload is cancelled.
    void upload.abort(true).catch(() => undefined)
  }
  signal?.addEventListener('abort', abort, { once: true })

  const run = async () => {
    await assertReadable(file)
    const [previous] = await upload.findPreviousUploads()
    if (signal?.aborted) throw abortError()
    if (previous) upload.resumeFromPreviousUpload(previous)
    return new Promise<string>((resolve, reject) => {
      upload.options.onError = (error) => {
        void discard(upload)
        void assertReadable(file).then(() => reject(error), reject)
      }
      upload.options.onSuccess = () => resolve(upload.url!)
      upload.start()
    })
  }

  try {
    return await Promise.race([run(), aborted])
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

/**
 * Deletes an upload tus-js-client gave up on, so it stops holding one of the owner's few unfinished-upload slots. Unlike
 * `upload.abort(true)`, this leaves the failed request alone: aborting it would erase the status and body the caller reads.
 */
async function discard(upload: Upload) {
  const url = upload.url
  if (!url) return
  await Upload.terminate(url, upload.options).catch(() => undefined)
  const storage = upload.options.urlStorage
  if (!storage) return
  const stored = (await upload.findPreviousUploads().catch(() => [])).filter((previous) => previous.uploadUrl === url)
  await Promise.all(stored.map((previous) => storage.removeUpload(previous.urlStorageKey)))
}

// The browser reads a picked file lazily, so moving or changing it on disk fails every later chunk before it is sent.
async function assertReadable(file: File) {
  await file.slice(0, 1).arrayBuffer()
}

function abortError() {
  return new DOMException('Upload cancelled', 'AbortError')
}
