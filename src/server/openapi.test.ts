import { expect, it } from 'vitest'
import { apiOpenApiDocument } from './openapi'

it('documents every model format the API takes, STEP included', () => {
  const document = JSON.stringify(apiOpenApiDocument())

  expect(document).toContain('An .stl, .3mf, .obj, .step, or .stp model of up to')
  expect(document).toContain('or the model is not .stl, .3mf, .obj, .step, or .stp.')
})

it('documents what refuses a slicer worker token and what its prefix is', () => {
  const document = JSON.stringify(apiOpenApiDocument())

  expect(document).toContain('a slicer worker token called any other endpoint, or another token called a slicer worker endpoint')
  expect(document).toContain('or an estimate for a claim that finished, ran out, or whose model or preset changed')
  expect(document).toContain('it starts with `stlq_api_`, or `stlq_slicer_` for a slicer worker')
})
