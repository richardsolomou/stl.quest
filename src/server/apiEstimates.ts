import { assetContentType } from '../core/assetKeys'
import { QUOTING_PROFILE_KINDS, type QuotingPreset } from '../core/quotingPresets'
import type { EstimateFailureCode } from '../core/slicerEstimates'
import { isGuestClaimId, type WorkerClaim } from '../core/slicerQuotes'
import { appPath } from '../basePath'
import { apiError, apiJson, apiRoute } from './api'
import { app } from './app'
import { finishedGuestUpload } from './publicUploads'
import { apiEstimateFailureInputSchema, apiEstimateResultInputSchema } from './apiSchemas'
import { assetResponse } from './assetDownloads'
import { logger } from './logger'
import { serverMessages } from './locale'

// The endpoints a slicer worker uses with its `estimate` token: claim a request, or a visitor's upload to the public form
// while slicer quotes are on, fetch its model, and post what the engine estimated or why it could not. Nothing else opens
// them, and an estimate token opens nothing else.

const jobPath = (id: string) => `/api/v1/estimate-jobs/${encodeURIComponent(id)}`

/** A claim as the worker reads it: the model to fetch, and the preset's profiles as JSON objects. */
export function apiEstimateJob(claim: WorkerClaim, preset: QuotingPreset) {
  return {
    id: claim.id,
    attempt: claim.attempts,
    leaseExpiresAt: new Date(claim.leaseExpiresAt).toISOString(),
    model: { format: claim.format, url: appPath(`${jobPath(claim.id)}/model`) },
    preset: {
      id: preset.id,
      name: preset.name,
      engine: preset.engine,
      digest: preset.digest,
      profiles: Object.fromEntries(QUOTING_PROFILE_KINDS.map((kind) => [kind, JSON.parse(preset.profiles[kind]) as unknown])),
    },
  }
}

// A worker asks every few seconds while idle, so a claim that found nothing is not recorded as an API call.
export const claimEstimateJob = apiRoute(
  'POST /api/v1/estimate-jobs',
  'estimate',
  async (context) => {
    const claimed = await context.service.claimEstimateWork(context.identity)
    if (!claimed) return new Response(null, { status: 204 })
    return Response.json(apiEstimateJob(claimed.claim, claimed.preset), {
      status: 201,
      headers: { location: appPath(jobPath(claimed.claim.id)) },
    })
  },
  (status) => status !== 204,
)

export const getEstimateModel = apiRoute('GET /api/v1/estimate-jobs/{id}/model', 'estimate', async (context, { request, params }) => {
  if (isGuestClaimId(params.id)) {
    const uploadId = await context.service.guestEstimateUpload(params.id, context.identity)
    const upload = await finishedGuestUpload((await app()).uploadDatastore, uploadId)
    if (!upload) return apiError('not_found', serverMessages().server.api.estimateJobNotFound)
    return assetResponse(request, upload, new Headers({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store' }))
  }
  const modelPath = await context.service.estimateModel(params.id, context.identity)
  let asset: { stream: ReadableStream; size: number }
  try {
    asset = await context.assets.read(modelPath)
  } catch (error) {
    // The error names the stored path, which carries the requester's file name, so only its code is logged.
    const code = (error as NodeJS.ErrnoException).code
    logger.warn({ event: 'estimate_model_missing', outcome: 'error', ...(code && { code }) }, 'estimate model missing in storage')
    return apiError('not_found', serverMessages().server.api.estimateJobNotFound)
  }
  const headers = new Headers({ 'Content-Type': assetContentType(modelPath), 'Cache-Control': 'private, no-store' })
  return assetResponse(request, asset, headers)
})

export const postEstimateResult = apiRoute('POST /api/v1/estimate-jobs/{id}/result', 'estimate', async (context, { request, params }) => {
  const result = await apiJson(request, apiEstimateResultInputSchema)
  return Response.json(
    apiEstimate(
      isGuestClaimId(params.id)
        ? await context.service.completeGuestEstimate(params.id, result, context.identity)
        : await context.service.completeEstimate(params.id, result, context.identity),
    ),
  )
})

export const postEstimateFailure = apiRoute('POST /api/v1/estimate-jobs/{id}/failure', 'estimate', async (context, { request, params }) => {
  const failure = await apiJson(request, apiEstimateFailureInputSchema)
  return Response.json(
    apiEstimate(
      isGuestClaimId(params.id)
        ? await context.service.failGuestEstimate(params.id, failure, context.identity)
        : await context.service.failEstimate(params.id, failure, context.identity),
    ),
  )
})

function apiEstimate(job: { id: string; status: string; seconds?: number; grams?: number; failureCode?: EstimateFailureCode }) {
  return {
    id: job.id,
    status: job.status as 'done' | 'failed',
    ...(job.seconds !== undefined && { seconds: job.seconds }),
    ...(job.grams !== undefined && { grams: job.grams }),
    ...(job.failureCode !== undefined && { failureCode: job.failureCode }),
  }
}
