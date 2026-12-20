import { createFileRoute } from '@tanstack/react-router'
import { claimEstimateJob } from '../../../server/apiEstimates'
import { apiHandlers } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/estimate-jobs')({
  server: { handlers: apiHandlers({ POST: claimEstimateJob }) },
})
