import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform, pipeline } from 'node:stream'
import { Server, type DataStore, type Upload } from '@tus/server'
import { z } from 'zod'
import { app } from './app'
import { AssetMemoryBusyError, SourceTooLargeError, TessellationBusyError } from './assets/queue'
import { PUBLIC_FORM_TOKEN_HEADER, PUBLIC_UPLOAD_LIMITS, PUBLIC_UPLOAD_PATH } from '../core/requestForm'
import { InvalidMeshError } from '../core/mesh/stl'
import { appPath } from '../basePath'
import { UploadRequestLimiter, validSameOrigin } from './uploadGuards'
import { uploadFailure } from './uploads'
import { hostedStorageRequiresRemote } from './storagePolicy'
import { clientAddress, publicUploadLimiter } from './publicRequestForm'
import { serverMessages } from './locale'
import { logger } from './logger'

type FormContext = NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof app>>['publicFormWorkspace']>>>
const requestContexts = new WeakMap<object, FormContext>()
const servers = new WeakMap<object, Server>()
const concurrentRequests = new UploadRequestLimiter(8, 2)
const takeUpload = publicUploadLimiter()

const metadataSchema = z.object({
  filename: z
    .string()
    .max(255)
    .transform((value) => path.basename(value)),
})

class GuestUploadError extends Error {
  constructor(
    readonly status_code: number,
    readonly body: string,
  ) {
    super(body)
  }
}

function tusError(error: unknown) {
  if (error instanceof GuestUploadError) return error
  if (error instanceof Response) return new GuestUploadError(error.status, error.statusText || 'upload rejected')
  if (error instanceof z.ZodError) return new GuestUploadError(400, error.issues[0]?.message ?? 'invalid upload metadata')
  return error instanceof Error ? error : new Error(String(error))
}

function contextFor(request: object) {
  const context = requestContexts.get(request)
  if (!context) throw new GuestUploadError(401, serverMessages().server.publicUpload.formTokenRequired)
  return context
}

/** A Response's message travels in its body; tus answers with `statusText`, so the message moves there. */
async function asTusResponse(error: unknown) {
  if (!(error instanceof Response)) return error
  const message = await error.text().catch(() => '')
  return new Response(null, { status: error.status, statusText: message || error.statusText })
}

async function readUpload(store: DataStore, upload: Upload, maxBytes: number) {
  if (upload.storage?.type === 'file' && upload.storage.path) return new Uint8Array(await fs.promises.readFile(upload.storage.path))
  const readable = store as DataStore & { read?: (id: string) => Promise<Readable> | Readable }
  if (!readable.read) throw new Error('upload store cannot read finished uploads')
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of await readable.read(upload.id)) {
    length += (chunk as Buffer).byteLength
    if (length > maxBytes) throw new GuestUploadError(413, 'upload is larger than it declared')
    chunks.push(chunk as Buffer)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

/**
 * Measures a finished guest upload in the asset worker and records the result. A model the worker cannot read is
 * removed with its record, so it holds none of the workspace's guest upload allowance.
 */
async function measure(store: DataStore, upload: Upload, context: FormContext) {
  const messages = serverMessages().server.publicUpload
  try {
    if (!(await context.service.receivedGuestUpload(upload.id))) throw new GuestUploadError(410, messages.expired)
    const size = upload.size ?? PUBLIC_UPLOAD_LIMITS.maxBytes
    const { filename } = metadataSchema.parse(upload.metadata ?? {})
    const measured = await context.assetQueue.measureModel(filename, size, async () => await readUpload(store, upload, size))
    const recorded = await context.service.measureGuestUpload(upload.id, {
      dimensions: measured.modelDimensions,
      volumeMm3: measured.modelVolumeMm3,
      surfaceAreaMm2: measured.modelSurfaceAreaMm2,
    })
    if (!recorded) throw new GuestUploadError(410, messages.expired)
  } catch (error) {
    await context.service.removeGuestUpload(upload.id)
    await store.remove(upload.id).catch(() => undefined)
    if (error instanceof GuestUploadError) throw error
    if (error instanceof InvalidMeshError) throw new GuestUploadError(422, messages.unreadable)
    if (error instanceof TessellationBusyError) throw new GuestUploadError(429, messages.conversionsBusy)
    if (error instanceof AssetMemoryBusyError) throw new GuestUploadError(429, messages.processingBusy)
    if (error instanceof SourceTooLargeError)
      throw new GuestUploadError(
        413,
        messages.tooLarge(Math.floor(Math.min(error.maxSourceBytes, PUBLIC_UPLOAD_LIMITS.maxBytes) / 1024 / 1024)),
      )
    // A worker timeout or crash fails the same way on every try, so the visitor gets a final answer and the log the cause.
    logger.error({ err: error, event: 'guest_upload_failed', outcome: 'error', status: 422 }, 'guest upload could not be measured')
    throw new GuestUploadError(422, messages.unreadable)
  }
  // A measured upload is quoted from geometry without its slicer estimate, so failing to ask for one fails nothing else.
  await context.service.requestGuestEstimate(upload.id).catch((error: unknown) => {
    // A database error carries its bound values, the upload's ID among them, so only its code is logged.
    const code = (error as { code?: unknown }).code
    logger.warn(
      { event: 'guest_estimate_request_failed', outcome: 'error', ...(typeof code === 'string' && { code }) },
      'guest upload estimate not requested',
    )
  })
}

/**
 * A visitor's finished upload, streamed as a slicer worker estimating it for the public quote fetches it, so a large
 * model is never held in memory whole, and cut off past the size it declared. Undefined once the tus upload is gone, never
 * finished, or cannot be opened; the error, which names the stored path, is left out.
 */
export async function finishedGuestUpload(store: DataStore, uploadId: string) {
  const upload = await store.getUpload(uploadId).catch(() => undefined)
  if (!upload?.size || upload.offset !== upload.size) return undefined
  const size = upload.size
  let source: Readable
  if (upload.storage?.type === 'file' && upload.storage.path) {
    const file = await fs.promises.open(upload.storage.path).catch(() => undefined)
    if (!file) return undefined
    source = file.createReadStream()
  } else {
    const readable = store as DataStore & { read?: (id: string) => Promise<Readable> | Readable }
    if (!readable.read) return undefined
    const stored = await Promise.resolve()
      .then(() => readable.read!(upload.id))
      .catch(() => undefined)
    if (!stored) return undefined
    source = stored
  }
  let length = 0
  const limited = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      length += chunk.byteLength
      if (length > size) done(new GuestUploadError(413, 'upload is larger than it declared'))
      else done(null, chunk)
    },
  })
  // The pipeline destroys the stored stream once the response is cancelled, fails, or passes the declared size, so a
  // worker that disconnects mid-download holds no file or storage connection open.
  pipeline(source, limited, () => {})
  return { size, stream: Readable.toWeb(limited) as ReadableStream }
}

function serverFor({ uploadDatastore: store, uploadLocker }: Pick<Awaited<ReturnType<typeof app>>, 'uploadDatastore' | 'uploadLocker'>) {
  const current = servers.get(store)
  if (current) return current
  store.extensions = store.extensions.filter((extension) => extension !== 'creation-defer-length')
  const server = new Server({
    path: appPath(PUBLIC_UPLOAD_PATH),
    datastore: store,
    locker: uploadLocker,
    maxSize: PUBLIC_UPLOAD_LIMITS.maxBytes,
    relativeLocation: true,
    namingFunction: () => crypto.randomUUID(),
    onResponseError: uploadFailure,
    onIncomingRequest: async (request, uploadId) => {
      try {
        const context = contextFor(request)
        if (request.method === 'POST') return
        // Every read goes through the token's workspace, so another workspace's upload answers as gone.
        if (request.method === 'DELETE') {
          if (!(await context.repository.guestUpload(uploadId, Date.now())))
            throw new GuestUploadError(404, serverMessages().server.publicUpload.expired)
          await context.service.removeGuestUpload(uploadId)
          return
        }
        // Each chunk that arrives gives an unfinished upload another idle period; one that stops arriving soon expires.
        if (!(await context.service.keepGuestUploadAlive(uploadId)))
          throw new GuestUploadError(404, serverMessages().server.publicUpload.expired)
      } catch (error) {
        throw tusError(await asTusResponse(error))
      }
    },
    onUploadCreate: async (request, upload) => {
      try {
        const context = contextFor(request)
        const { filename } = metadataSchema.parse(upload.metadata ?? {})
        if (!upload.size) throw new GuestUploadError(400, 'upload length required')
        const address = clientAddress(request)
        const limit = takeUpload(address)
        if (!limit.allowed) throw new GuestUploadError(429, serverMessages().server.publicUpload.tooMany)
        const instance = await app()
        await instance.staging.assertCapacity(upload.size)
        await context.service.startGuestUpload({
          id: upload.id,
          fileName: filename,
          bytes: upload.size,
          client: instance.guestClientKey(address),
        })
        return {}
      } catch (error) {
        const refused = tusError(await asTusResponse(error))
        if (refused instanceof GuestUploadError && refused.status_code === 429)
          // An operator sees a form under pressure here: a busy workspace, or one address starting or holding too many.
          logger.warn(
            { event: 'guest_upload_refused', workspace_id: requestContexts.get(request)?.workspace.id, status: 429 },
            'guest upload refused',
          )
        throw refused
      }
    },
    onUploadFinish: async (request, upload) => {
      try {
        // The PATCH that finished it already passed onIncomingRequest's check for this workspace.
        await measure(store, upload, contextFor(request))
        return {}
      } catch (error) {
        throw tusError(await asTusResponse(error))
      }
    },
  })
  servers.set(store, server)
  return server
}

/**
 * Takes a visitor's model for a workspace's public form, before any request exists. Each request carries the token the
 * form page issued, which names the workspace; the model is measured when it finishes and expires a few hours later.
 */
export async function handlePublicUpload(request: Request) {
  const messages = serverMessages().server
  if (!validSameOrigin(request)) return Response.json({ error: messages.upload.crossOrigin }, { status: 403 })
  const instance = await app()
  const context = await instance.publicFormWorkspace(request.headers.get(PUBLIC_FORM_TOKEN_HEADER) ?? '')
  if (!context) return Response.json({ error: messages.publicUpload.formTokenRequired }, { status: 401 })
  if (hostedStorageRequiresRemote(context.storage)) return Response.json({ error: messages.upload.remoteStorageRequired }, { status: 503 })
  if (!context.storageReady) return Response.json({ error: messages.upload.storageNotReady }, { status: 503 })
  const release = concurrentRequests.enter(clientAddress(request))
  if (!release) return Response.json({ error: messages.publicUpload.tooMany }, { status: 429 })
  requestContexts.set(request, context)
  try {
    return await serverFor(instance).handleWeb(request)
  } finally {
    requestContexts.delete(request)
    release()
  }
}
