import { describe, expect, it } from 'vitest'
import { apiErrorCode, apiMaterials, apiPrinters, apiRequest, apiRequestPage } from './api'
import type { Consumable } from './consumables'
import type { PrinterProfile, PublicPrintRequest } from './types'

function listed(fields: Partial<PublicPrintRequest> = {}): PublicPrintRequest {
  return {
    id: 'r1',
    number: 1,
    name: 'Bracket',
    quantity: 3,
    counts: { todo: 2, in_progress: 1 },
    orders: {},
    hasThumbnail: false,
    createdAt: Date.parse('2026-12-19T10:00:00Z'),
    updatedAt: Date.parse('2026-12-19T11:00:00Z'),
    requesterId: 'u1',
    requesterName: 'Grace',
    mine: false,
    canEdit: true,
    canDelete: true,
    canArchive: true,
    hasFile: true,
    hasSourceImage: false,
    hasPreview: false,
    material: null,
    groups: [],
    ...fields,
  } as PublicPrintRequest
}

describe('apiRequest', () => {
  it('counts the copies in every stage, and the estimate with the admin’s adjustments', () => {
    const request = apiRequest(
      listed({
        printType: 'filament',
        printer: { id: 'mk4', name: 'Prusa MK4', printType: 'filament' },
        automaticEstimatedMaterial: 12,
        automaticEstimatedPrintMinutes: 50,
        estimatedMaterialUnit: 'g',
        estimatedPrintMinutesOverride: 80,
      }),
    )

    expect(request).toMatchObject({
      printer: { id: 'mk4', name: 'Prusa MK4' },
      tag: 'SQ-1',
      stages: { todo: 2, up_next: 0, in_progress: 1, post_processing: 0, done: 0 },
      estimate: { material: 12, materialUnit: 'g', printMinutes: 80 },
      requester: { kind: 'member', id: 'u1', name: 'Grace' },
      archivedAt: null,
      createdAt: '2026-12-19T10:00:00.000Z',
    })
  })

  it('names a contact by their name and email, and leaves the estimate out until it is whole', () => {
    const request = apiRequest(
      listed({
        requesterId: 'contact:r1',
        contact: { name: 'Ada', email: 'ada@example.com' },
        printType: 'filament',
        automaticEstimatedMaterial: 12,
        archivedAt: 5,
      }),
    )

    expect([request.requester, request.estimate, request.archivedAt]).toEqual([
      { kind: 'contact', name: 'Ada', email: 'ada@example.com' },
      null,
      '1970-01-01T00:00:00.005Z',
    ])
  })
})

describe('apiPrinters', () => {
  it('lists the printers in use, with a build volume only when all three sides are known', () => {
    const printers: PrinterProfile[] = [
      { id: 'mk4', name: 'Prusa MK4', printType: 'filament', widthMm: 250, depthMm: 210, heightMm: 220 },
      { id: 'mars', name: 'Mars', printType: 'resin', widthMm: 130 },
      { id: 'old', name: 'Old', printType: 'filament', archived: true },
    ]

    expect(apiPrinters(printers)).toEqual([
      { id: 'mk4', name: 'Prusa MK4', printType: 'filament', buildVolume: { widthMm: 250, depthMm: 210, heightMm: 220 } },
      { id: 'mars', name: 'Mars', printType: 'resin' },
    ])
  })
})

describe('apiMaterials', () => {
  it('lists filaments then resins, each in the workspace’s order, with a colour where one is set', () => {
    const consumables: Consumable[] = [
      { id: 'grey', kind: 'resin', name: 'Standard Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 },
      { id: 'black', kind: 'filament', name: 'PLA Black', pricePerKg: 20, colour: { name: 'Black', hex: '#000000' } },
      { id: 'white', kind: 'filament', name: 'PLA White', pricePerKg: 20 },
    ]

    expect(apiMaterials(consumables)).toEqual([
      { id: 'black', kind: 'filament', name: 'PLA Black', colour: { name: 'Black', hex: '#000000' } },
      { id: 'white', kind: 'filament', name: 'PLA White' },
      { id: 'grey', kind: 'resin', name: 'Standard Grey' },
    ])
  })
})

describe('apiRequestPage', () => {
  const requests = [
    listed({ id: 'old', number: 1, createdAt: 1, counts: { todo: 1 } }),
    listed({ id: 'new', number: 3, createdAt: 3, counts: { done: 1 } }),
    listed({ id: 'mid', number: 2, createdAt: 2, counts: { todo: 1, done: 1 } }),
  ]
  const ids = (page: ReturnType<typeof apiRequestPage>) => page.data.map(({ id }) => id)

  it('pages newest first and counts every match', () => {
    const first = apiRequestPage(requests, { limit: 2, offset: 0 })
    const rest = apiRequestPage(requests, { limit: 2, offset: 2 })

    expect([ids(first), first.total, ids(rest)]).toEqual([['new', 'mid'], 3, ['old']])
  })

  it('keeps only requests with a copy in the stage asked for', () => {
    const page = apiRequestPage(requests, { stage: 'todo', limit: 50, offset: 0 })

    expect([ids(page), page.total]).toEqual([['mid', 'old'], 2])
  })
})

describe('apiErrorCode', () => {
  it('names each status the API sends, answers paused uploads as unavailable, and a full disk as too large', () => {
    expect([409, 413, 415, 422, 423, 503, 507, 418, 502].map(apiErrorCode)).toEqual([
      'conflict',
      'payload_too_large',
      'unsupported_media_type',
      'unprocessable',
      'unavailable',
      'unavailable',
      'payload_too_large',
      'invalid_request',
      'internal',
    ])
  })
})
