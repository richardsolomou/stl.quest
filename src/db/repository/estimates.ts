import type { EstimateJob } from '../../core/slicerEstimates'
import type { estimateJobs } from '../schema'

type Row = typeof estimateJobs.$inferSelect

export function estimateJob(row: Row): EstimateJob {
  return {
    id: row.id,
    requestId: row.requestId,
    presetId: row.presetId,
    presetDigest: row.presetDigest,
    modelPath: row.modelPath,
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
