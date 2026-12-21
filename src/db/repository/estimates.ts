import type { EstimateCandidate, EstimateJob } from '../../core/slicerEstimates'
import { requests, type estimateJobs } from '../schema'

type Row = typeof estimateJobs.$inferSelect

/** The request columns that decide what a request is estimated with (see `estimateTarget`). */
export const estimateRequestColumns = {
  requestId: requests.id,
  filePath: requests.filePath,
  meshPath: requests.meshPath,
  printerId: requests.printerId,
  printType: requests.printType,
  modelRevision: requests.modelRevision,
}

export function estimateRequest(row: {
  filePath: string | null
  meshPath: string | null
  printerId: string | null
  printType: 'resin' | 'filament' | null
  modelRevision: number
}): Omit<EstimateCandidate, 'requestId' | 'job'> {
  return {
    modelRevision: row.modelRevision,
    ...(row.filePath !== null && { filePath: row.filePath }),
    ...(row.meshPath !== null && { meshPath: row.meshPath }),
    ...(row.printerId !== null && { printerId: row.printerId }),
    ...(row.printType !== null && { requestedPrintType: row.printType }),
  }
}

export function estimateJob(row: Row): EstimateJob {
  return {
    id: row.id,
    requestId: row.requestId,
    presetId: row.presetId,
    presetDigest: row.presetDigest,
    modelPath: row.modelPath,
    modelRevision: row.modelRevision,
    status: row.status,
    attempts: row.attempts,
    claimedAt: row.claimedAt,
    leaseExpiresAt: row.leaseExpiresAt,
    ...(row.seconds !== null && { seconds: row.seconds }),
    ...(row.grams !== null && { grams: row.grams }),
    ...(row.engineVersion !== null && { engineVersion: row.engineVersion }),
    ...(row.failureCode !== null && { failureCode: row.failureCode }),
    ...(row.failureDetail !== null && { failureDetail: row.failureDetail }),
    ...(row.completedAt !== null && { completedAt: row.completedAt }),
  }
}
