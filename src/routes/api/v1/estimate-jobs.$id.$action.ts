import { createFileRoute } from '@tanstack/react-router'
import { getEstimateModel, postEstimateFailure, postEstimateResult } from '../../../server/apiEstimates'
import { actionHandlers } from '../../../server/apiV1'

export const Route = createFileRoute('/api/v1/estimate-jobs/$id/$action')({
  server: {
    handlers: actionHandlers({
      model: { GET: getEstimateModel },
      result: { POST: postEstimateResult },
      failure: { POST: postEstimateFailure },
    }),
  },
})
