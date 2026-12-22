import { describe, expect, it } from 'vitest'
import { MODEL_FORMATS } from '@/core/assetKeys'
import { workflow } from '@/core/workflow'
import { llmsText } from './llms'
import { OUTSIDE_THE_PRODUCT } from './site'

describe('llmsText', () => {
  it('names the slicers a print opens in from the slicer list', () => {
    expect(llmsText()).toContain('A print opens straight in OrcaSlicer through a short-lived link')
  })

  it('names every workflow stage in order', () => {
    expect(llmsText()).toContain(`Queue, Up next, Printing, Finishing, and Ready`)
  })

  it('names the stages the application defines', () => {
    expect(workflow.statuses.map((status) => status.label).every((label) => llmsText().includes(label))).toBe(true)
  })

  it('names every model format the application accepts', () => {
    expect(MODEL_FORMATS.every((format) => llmsText().includes(format.toUpperCase()))).toBe(true)
  })

  it('states the free hosted allowance', () => {
    expect(llmsText()).toContain('include 1.0 GB of storage on the Free plan')
  })

  it('sends visitors to the hosted service at its own address', () => {
    expect(llmsText()).toContain('(https://stl.quest/sign-in?signup=true)')
  })

  it('links the App Store app', () => {
    expect(llmsText()).toContain('[iPhone and iPad app](https://apps.apple.com/app/stl-quest/id6849779639)')
  })

  it('does not claim self-hosted installs are unlimited', () => {
    expect(llmsText()).not.toMatch(/no limits/i)
  })

  it('names everything the page says it leaves to other tools', () => {
    expect(OUTSIDE_THE_PRODUCT.every(({ clause }) => llmsText().includes(clause))).toBe(true)
  })

  it('describes the API and its MCP server as far as they ship and links their guide', () => {
    expect(llmsText()).toContain('move its copies between stages, and price a model or a request without creating one')
    expect(llmsText()).toContain('an MCP server at `/api/mcp` offers an AI agent the same operations as tools')
    expect(llmsText()).toMatch(/\[API guide\]\(https:\/\/\S+\/api\.md\)/)
  })

  it('says usage and stock tracking is off until turned on', () => {
    expect(llmsText()).toContain('Usage and stock, off until an admin turns it on')
  })

  it('describes the public request form as off until an admin opens it', () => {
    expect(llmsText()).toContain('Public request form, off until an admin opens it')
  })
})
