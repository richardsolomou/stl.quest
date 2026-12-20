import { assetContentType, modelFormat } from '../core/assetKeys'
import { QUOTING_PROFILE_KINDS, type QuotingPreset } from '../core/quotingPresets'
import type { EstimateJob } from '../core/slicerEstimates'
import { appPath } from '../basePath'
import { apiError, apiJson, apiRoute } from './api'
import { apiEstimateFailureInputSchema, apiEstimateResultInputSchema } from './apiSchemas'
import { assetResponse } from './assetDownloads'
import { logger } from './logger'
import { serverMessages } from './locale'

// The endpoints a slicer worker uses with its `estimate` token: claim a request, fetch its model, and post what the
// engine estimated or why it could not. Nothing else opens them, and an estimate token opens nothing else.

const jobPath = (id: string) => `/api/v1/estimate-jobs/${encodeURIComponent(id)}`

/** A claim as the worker reads it: the model to fetch, and the preset's profiles as JSON objects. */
export function apiEstimateJob(job: EstimateJob, preset: QuotingPreset) {
  return {
    id: job.id,
    attempt: job.attempts,
    leaseExpiresAt: new Date(job.leaseExpiresAt).toISOString(),
    model: { format: modelFormat(job.modelPath) as 'stl' | 'obj', url: appPath(`${jobPath(job.id)}/model`) },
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
    const claimed = await context.service.claimEstimate(context.identity)
    if (!claimed) return new Response(null, { status: 204 })
    return Response.json(apiEstimateJob(claimed.job, claimed.preset), {
      status: 201,
      headers: { location: appPath(jobPath(claimed.job.id)) },
    })
  },
  (status) => status !== 204,
)

export const getEstimateModel = apiRoute('GET /api/v1/estimate-jobs/{id}/model', 'estimate', async (context, { request, params }) => {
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
  return Response.json(apiEstimate(await context.service.completeEstimate(params.id, result, context.identity)))
})

export const postEstimateFailure = apiRoute('POST /api/v1/estimate-jobs/{id}/failure', 'estimate', async (context, { request, params }) => {
  const failure = await apiJson(request, apiEstimateFailureInputSchema)
  return Response.json(apiEstimate(await context.service.failEstimate(params.id, failure, context.identity)))
})

function apiEstimate(job: EstimateJob) {
  return {
    id: job.id,
    status: job.status as 'done' | 'failed',
    ...(job.seconds !== undefined && { seconds: job.seconds }),
    ...(job.grams !== undefined && { grams: job.grams }),
    ...(job.failureCode !== undefined && { failureCode: job.failureCode }),
  }
}
