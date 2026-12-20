import { expect, it } from 'vitest'
import { apiOpenApiDocument } from './openapi'

it('documents every model format the API takes, STEP included', () => {
  const document = JSON.stringify(apiOpenApiDocument())

  expect(document).toContain('An .stl, .3mf, .obj, .step, or .stp model of up to')
  expect(document).toContain('or the model is not .stl, .3mf, .obj, .step, or .stp.')
})
