import fs from 'node:fs'
import path from 'node:path'
import { Server } from '@tus/server'
import { FileStore } from '@tus/file-store'
import type { DataStore } from '@tus/server'
import { z } from 'zod'
import { app } from './app'
import { MAX_UPLOAD_BYTES } from '../core/uploadLimits'
import { MODEL_FILE_EXTENSIONS, modelFormat } from '../core/assetKeys'
import { PRINT_TYPES } from '../core/types'
import {
  MAX_REQUEST_NAME_LENGTH,
  MAX_REQUEST_NOTES_LENGTH,
  MAX_REQUEST_QUANTITY,
  MAX_REQUEST_SOURCE_URL_LENGTH,
  MIN_REQUEST_QUANTITY,
  validSourceUrl,
} from '../core/request'
import { UPLOAD_IDLE, UPLOAD_TTL } from '../adapters/tus'
import type { NewUploadedRequestInput } from '../core/services'
import { UploadRequestLimiter, validSameOrigin } from './uploadGuards'
import { hostedStorageRequiresRemote } from './storagePolicy'
import { logger } from './logger'
import { serverMessages } from './locale'
import { storagePlans } from '../core/plans'
import { reportStorageLimit } from './managedStorage'
import { withServerSpan } from './optionalTelemetry'
import { appPath } from '../basePath'
import { MAX_USER_NAME_LENGTH } from '../core/identity'
import { requesterSchema } from './schemas'
import { requesterNeedsAdmin } from '../core/requester'
import { MAX_EMAIL_ADDRESS_LENGTH } from '../core/email'

const WORKSPACE_METADATA_KEY = 'stlQuestWorkspaceId'
const uploadRequests = new UploadRequestLimiter()
// Only the workspace's ID is read, so an API call's context, which names less of the workspace, uploads too.
type UploadContext = Omit<Awaited<ReturnType<Awaited<ReturnType<typeof app>>['workspace']>>, 'workspace'> & { workspace: { id: string } }
/**
 * What an upload request runs as. An API call names its upload's ID up front, so a refused upload can be cleaned up,
 * and keeps the service's refusal, whose message tus would otherwise drop.
 */
type UploadScope = { context: UploadContext; cancelId?: string; uploadId?: string; refusal?: unknown }
const requestContexts = new WeakMap<object, UploadScope>()
type AppInstance = Awaited<ReturnType<typeof app>>
const servers = new WeakMap<object, Map<string, Server>>()

const optionalMetadataString = (max: number) =>
  z.preprocess((value) => (value === null ? undefined : value), z.string().trim().max(max).optional())

const metadataSchema = z.object({
  filename: z
    .string()
    .max(255)
    .transform((value) => path.basename(value))
    .refine((value) => modelFormat(value) !== undefined, `only ${MODEL_FILE_EXTENSIONS.join(', ')} files are accepted`),
  name: z.string().trim().min(1).max(MAX_REQUEST_NAME_LENGTH),
  quantity: z.coerce.number().int().min(MIN_REQUEST_QUANTITY).max(MAX_REQUEST_QUANTITY),
  notes: optionalMetadataString(MAX_REQUEST_NOTES_LENGTH),
  sourceUrl: optionalMetadataString(MAX_REQUEST_SOURCE_URL_LENGTH).refine(
    (value) => !value || validSourceUrl(value),
    'source URL must be an http(s) link',
  ),
  requestedPrintType: z.enum(PRINT_TYPES),
  // Present when the upload completes a link-only request instead of creating a new one.
  attachToRequestId: z.preprocess((value) => (value === null ? undefined : value), z.string().uuid().optional()),
  // Both present when an admin makes the request for someone without an account.
  contactName: optionalMetadataString(MAX_USER_NAME_LENGTH),
  contactEmail: optionalMetadataString(MAX_EMAIL_ADDRESS_LENGTH),
  requesterUserId: optionalMetadataString(100),
  materialId: optionalMetadataString(100),
})

function tusError(error: unknown): Error & { status_code: number; body: string } {
  if (error instanceof Response) {
    const wrapped = new Error(error.statusText || 'upload rejected') as Error & { status_code: number; body: string }
    wrapped.status_code = error.status
    wrapped.body = error.statusText || 'upload rejected'
    return wrapped
  }
  if (error instanceof z.ZodError) {
    const wrapped = new Error(error.issues[0]?.message ?? 'invalid upload metadata') as Error & { status_code: number; body: string }
    wrapped.status_code = 400
    wrapped.body = wrapped.message
    return wrapped
  }
  const wrapped = (error instanceof Error ? error : new Error(String(error))) as Error & { status_code: number; body: string }
  wrapped.status_code ||= 500
  wrapped.body ||= wrapped.message
  return wrapped
}

// tus answers a failure itself, so a 5xx would otherwise never reach the logs, and its raw message could name storage paths.
export function uploadFailure(_request: Request, error: Error | { status_code: number; body: string }) {
  const status = 'status_code' in error && typeof error.status_code === 'number' ? error.status_code : 500
  if (status === 501) return { status_code: status, body: 'unsupported upload extension' }
  if (status < 500) return undefined
  logger.error(
    { err: error instanceof Error ? error : new Error(error.body.trim()), event: 'upload_failed', outcome: 'error', status },
    'upload failed',
  )
  return { status_code: status, body: 'upload failed' }
}

/** Keeps the first refusal of an upload request for the API, which answers with its message, and wraps it for tus. */
function refused(request: object, error: unknown) {
  const scope = requestContexts.get(request)
  if (scope && scope.refusal === undefined) scope.refusal = error
  return tusError(error)
}

function contextFor(request: object) {
  const context = requestContexts.get(request)
  if (!context) throw tusError(new Response('unauthenticated', { status: 401, statusText: 'unauthenticated' }))
  return context
}

async function finalizeUpload(
  uploadId: string,
  metadata: Record<string, string | null> | undefined,
  sourcePath: string,
  context: UploadContext,
) {
  const completed = await context.repository.getCompletedUpload(uploadId, context.identity.id)
  if (completed) return completed
  const parsed = metadataSchema.parse(metadata ?? {})
  const request: NewUploadedRequestInput = {
    name: parsed.name,
    fileName: parsed.filename,
    quantity: parsed.quantity,
    notes: parsed.notes || undefined,
    sourceUrl: parsed.sourceUrl || undefined,
    requestedPrintType: parsed.requestedPrintType,
    materialId: parsed.materialId || undefined,
    requester: uploadRequester(parsed),
  }
  const instance = await app()
  const part = instance.staging.uploadPart(uploadId)
  if ((await instance.staging.size(part)) === 0) await instance.staging.adoptUpload(sourcePath, part)
  const attachTo = parsed.attachToRequestId
  const requestId = await withServerSpan('upload.finalize', () =>
    attachTo
      ? context.service.attachModel(uploadId, part, attachTo, parsed.filename, context.identity)
      : context.service.createUploadedRequest(uploadId, part, request, context.identity),
  )
  await context.assetQueue.enqueue(requestId)
  logger.info(
    {
      event: 'upload_finalized',
      outcome: 'success',
      upload_id: uploadId,
      request_id: requestId,
      workspace_id: context.workspace.id,
      posthogDistinctId: context.identity.id,
      printType: request.requestedPrintType,
      attached: Boolean(parsed.attachToRequestId),
    },
    'upload finalized',
  )
  return requestId
}

function serverFor(instance: AppInstance, workspaceId: string) {
  let runtimeServers = servers.get(instance.uploadDatastore)
  if (!runtimeServers) {
    runtimeServers = new Map()
    servers.set(instance.uploadDatastore, runtimeServers)
  }
  const current = runtimeServers.get(workspaceId)
  if (current) return current
  const store = instance.uploadDatastore
  store.extensions = store.extensions.filter((extension) => extension !== 'creation-defer-length')
  const server = new Server({
    path: appPath('/api/upload'),
    datastore: store,
    locker: instance.uploadLocker,
    maxSize: MAX_UPLOAD_BYTES,
    relativeLocation: true,
    namingFunction: (request) => requestContexts.get(request)?.uploadId ?? crypto.randomUUID(),
    onResponseError: uploadFailure,
    onIncomingRequest: async (request, uploadId) => {
      try {
        const scope = contextFor(request)
        const { context } = scope
        if (request.method !== 'POST') {
          if (request.method === 'DELETE') {
            if (!(await context.repository.canCancelUpload(uploadId, context.identity.id)))
              throw new Response('upload cannot be cancelled', { status: 409, statusText: 'upload cannot be cancelled' })
            scope.cancelId = uploadId
            return
          }
          const upload = await store.getUpload(uploadId).catch(() => undefined)
          if (uploadWorkspaceId(upload?.metadata) !== context.workspace.id) {
            throw new Response('upload belongs to another workspace', { status: 409, statusText: 'workspace changed' })
          }
          if (
            !upload?.size ||
            !(await context.repository.refreshUploadSession(uploadId, context.identity.id, Date.now() + UPLOAD_TTL, upload.size))
          )
            throw new Response('upload session expired', { status: 409, statusText: 'upload session expired' })
          if (upload.offset === upload.size && upload.storage?.path) {
            await finalizeUpload(upload.id, upload.metadata, upload.storage.path, context)
          }
        }
      } catch (error) {
        throw tusError(error)
      }
    },
    onUploadCreate: async (request, upload) => {
      try {
        const { context } = contextFor(request)
        // Refused before any bytes arrive; finishing the upload checks the requester again in the service.
        const requester = uploadRequester(metadataSchema.parse(upload.metadata ?? {}))
        if (requesterNeedsAdmin(requester, context.identity.id) && context.identity.role !== 'admin') {
          throw new Response('forbidden', { status: 403, statusText: 'forbidden' })
        }
        if (!upload.size) throw new Response('upload length required', { status: 400, statusText: 'upload length required' })
        await instance.staging.assertCapacity(upload.size)
        const now = Date.now()
        const plan = await context.repository.managedStoragePlan()
        const managedQuota = storagePlans[plan].quotaBytes
        const limitReached = () =>
          reportStorageLimit(instance.telemetry, {
            workspaceId: context.workspace.id,
            person: context.identity.id,
            source: 'upload',
            plan,
          })
        const availableBytes = context.storage.adapter === 'managed' ? managedQuota : MAX_UPLOAD_BYTES
        if (upload.size > availableBytes) {
          if (context.storage.adapter === 'managed') limitReached()
          throw new Response('managed storage quota exceeded', { status: 413, statusText: 'managed storage quota exceeded' })
        }
        await context.repository.createUploadSession(upload.id, context.identity.id, now + UPLOAD_TTL, 3, now + UPLOAD_TTL - UPLOAD_IDLE)
        if (
          !(await context.repository.reserveUpload(upload.id, context.identity.id, upload.size, Date.now() + UPLOAD_TTL, {
            count: 3,
            bytes: availableBytes,
            managedBytes: context.storage.adapter === 'managed' ? availableBytes : undefined,
          }))
        ) {
          if (context.storage.adapter === 'managed' && upload.size > (await context.repository.managedStorageRemaining(managedQuota))) {
            limitReached()
            throw new Response('managed storage is full', { status: 413, statusText: 'managed storage is full' })
          }
          throw new Response('too many incomplete uploads', { status: 429, statusText: 'too many incomplete uploads' })
        }
        return { metadata: { ...upload.metadata, [WORKSPACE_METADATA_KEY]: context.workspace.id } }
      } catch (error) {
        throw refused(request, error)
      }
    },
    onUploadFinish: async (request, upload) => {
      try {
        const { context } = contextFor(request)
        if (uploadWorkspaceId(upload.metadata) !== context.workspace.id) {
          throw new Response('upload belongs to another workspace', { status: 409, statusText: 'workspace changed' })
        }
        if (!upload.storage?.path) throw new Error('completed upload has no staged file')
        const requestId = await finalizeUpload(upload.id, upload.metadata, upload.storage.path, context)
        return { headers: { 'X-Request-Id': requestId } }
      } catch (error) {
        throw refused(request, error)
      }
    },
  })
  runtimeServers.set(workspaceId, server)
  return server
}

function uploadWorkspaceId(metadata: Record<string, string | null> | undefined) {
  return metadata?.[WORKSPACE_METADATA_KEY]
}

/** Why the workspace takes no upload right now, or undefined when it does. */
async function uploadRefusal(context: UploadContext) {
  if (hostedStorageRequiresRemote(context.storage)) return { status: 503, error: serverMessages().server.upload.remoteStorageRequired }
  if (!context.storageReady) return { status: 503, error: serverMessages().server.upload.storageNotReady }
  if (await context.storageMigration.active())
    return { status: 423, error: 'storage migration is in progress — uploads are temporarily paused' }
  return undefined
}

export async function handleUpload(request: Request) {
  if (!validSameOrigin(request)) return Response.json({ error: serverMessages().server.upload.crossOrigin }, { status: 403 })
  const instance = await app()
  const context = await instance.workspace(request.headers)
  const refusal = await uploadRefusal(context)
  if (refusal) return Response.json({ error: refusal.error }, { status: refusal.status })
  const release = uploadRequests.enter(`${context.workspace.id}:${context.identity.id}`)
  if (!release) return Response.json({ error: 'too many concurrent upload requests' }, { status: 429 })
  const scope: UploadScope = { context }
  requestContexts.set(request, scope)
  try {
    const response = await serverFor(instance, context.workspace.id).handleWeb(request)
    if ((response.ok || response.status === 404) && scope.cancelId)
      await context.repository.releaseUploadSession(scope.cancelId, context.identity.id)
    return response
  } finally {
    requestContexts.delete(request)
    release()
  }
}

export async function cleanExpiredTusUploads(store: DataStore) {
  if (!(store instanceof FileStore)) return 0
  await fs.promises.mkdir(store.directory, { recursive: true })
  const removedIncomplete = await new Server({ path: '/api/upload', datastore: store }).cleanUpExpiredUploads()
  const now = Date.now()
  let removedCompleted = 0
  for (const uploadId of (await store.configstore.list?.()) ?? []) {
    const upload = await store.configstore.get(uploadId)
    if (!upload?.creation_date || now - new Date(upload.creation_date).getTime() <= UPLOAD_TTL) continue
    await store.remove(uploadId).catch(() => undefined)
    removedCompleted++
  }
  return removedIncomplete + removedCompleted
}

/** The requester an upload names in its metadata, when it is for someone other than the uploader. */
function uploadRequester(metadata: { contactName?: string; contactEmail?: string; requesterUserId?: string }) {
  if (metadata.requesterUserId) return requesterSchema.parse({ kind: 'member', userId: metadata.requesterUserId })
  if (!metadata.contactName && !metadata.contactEmail) return undefined
  return requesterSchema.parse({ kind: 'contact', name: metadata.contactName, email: metadata.contactEmail })
}

/** What a request made from a whole model takes besides the file, as a browser upload sends it in its metadata. */
export type ModelRequestFields = {
  name: string
  quantity: number
  notes?: string
  sourceUrl?: string
  requestedPrintType: string
  materialId?: string
  requester: { kind: 'member'; userId: string } | { kind: 'contact'; name: string; email: string }
}

/**
 * Makes a request from a model sent whole, as the API receives it, through the browser upload's own tus server: one
 * creation-with-upload POST runs the same checks, quotas, staging, and finalisation. Answers the new request's ID; a
 * thrown Response is the refusal, with the service's own message where it gave one.
 */
export async function createRequestFromModel(
  context: UploadContext,
  file: { name: string; size: number; blob: Blob },
  fields: ModelRequestFields,
) {
  const refusal = await uploadRefusal(context)
  if (refusal) throw new Response(refusal.error, { status: refusal.status })
  const instance = await app()
  // The API limits its own model uploads, so it takes none of the browser's upload slots, which it could fill.
  const uploadId = crypto.randomUUID()
  const { requester, ...request } = fields
  const metadata = {
    filename: file.name,
    ...request,
    quantity: String(request.quantity),
    ...(requester.kind === 'member'
      ? { requesterUserId: requester.userId }
      : { contactName: requester.name, contactEmail: requester.email }),
  }
  const upload = new Request(new URL(appPath('/api/upload'), 'http://localhost'), {
    method: 'POST',
    headers: {
      'tus-resumable': '1.0.0',
      'upload-length': String(file.size),
      'upload-metadata': Object.entries(metadata)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`)
        .join(','),
      'content-type': 'application/offset+octet-stream',
    },
    body: file.blob,
  })
  const scope: UploadScope = { context, uploadId }
  requestContexts.set(upload, scope)
  try {
    const response = await serverFor(instance, context.workspace.id).handleWeb(upload)
    const requestId = response.headers.get('x-request-id')
    if (response.ok && requestId) return requestId
    // Nothing of a refused upload stays behind, its staged copy included, unless a request was made from it after all.
    // The API never resumes an upload, so nothing else would remove the copy before a restart.
    if (!(await context.repository.getCompletedUpload(uploadId, context.identity.id).catch(() => undefined)))
      await instance.staging.remove(instance.staging.uploadPart(uploadId)).catch(() => undefined)
    await context.repository.releaseUploadSession(uploadId, context.identity.id).catch(() => undefined)
    await instance.uploadDatastore.remove(uploadId).catch(() => undefined)
    if (scope.refusal instanceof Response) throw scope.refusal
    throw new Response((await response.text()) || 'upload rejected', { status: response.ok ? 500 : response.status })
  } finally {
    requestContexts.delete(upload)
  }
}
