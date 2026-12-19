import { requestTag } from './request'
import { consumablesOfKind, type Consumable } from './consumables'
import { activeItems } from './inventory'
import { requestPrintEstimate } from './printEstimates'
import type { PrintType, PrinterProfile, PublicPrintRequest } from './types'
import { workflow } from './workflow'

/** Every v1 error answers as `{ "error": { "code", "message" } }`; callers branch on `code`, never on the message. */
export const API_ERROR_CODES = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  unprocessable: 422,
  rate_limited: 429,
  internal: 500,
  unavailable: 503,
} as const
export type ApiErrorCode = keyof typeof API_ERROR_CODES

/** The code of an error with this status, for errors the API did not name itself. */
export function apiErrorCode(status: number): ApiErrorCode {
  // Uploads pause while storage moves, which the app answers as 423; to a caller that is the service being unavailable.
  if (status === 423) return 'unavailable'
  // A full disk answers 507; to a caller, the model is larger than the storage has room for.
  if (status === 507) return 'payload_too_large'
  const named = Object.entries(API_ERROR_CODES).find(([, code]) => code === status)?.[0] as ApiErrorCode | undefined
  return named ?? (status >= 500 ? 'internal' : 'invalid_request')
}

export type ApiPrinter = {
  id: string
  name: string
  printType: PrinterProfile['printType']
  buildVolume?: { widthMm: number; depthMm: number; heightMm: number }
}

/** The printers in use, in the workspace's order, as the API names them. */
export function apiPrinters(printers: PrinterProfile[]): ApiPrinter[] {
  return activeItems(printers).map(({ id, name, printType, widthMm, depthMm, heightMm }) => ({
    id,
    name,
    printType,
    ...(widthMm !== undefined && depthMm !== undefined && heightMm !== undefined && { buildVolume: { widthMm, depthMm, heightMm } }),
  }))
}

export type ApiMaterial = { id: string; kind: 'filament' | 'resin'; name: string; colour?: { name: string; hex: string } }

/** The filaments and resins in use, each kind in the workspace's order, so the first of a kind is a quote's default. */
export function apiMaterials(consumables: Consumable[]): ApiMaterial[] {
  return [
    ...consumablesOfKind(consumables, 'filament').map(({ id, name, colour }) => ({
      id,
      kind: 'filament' as const,
      name,
      ...(colour && { colour: { name: colour.name, hex: colour.hex } }),
    })),
    ...consumablesOfKind(consumables, 'resin').map(({ id, name }) => ({ id, kind: 'resin' as const, name })),
  ]
}

/** The stages a request's copies move through, in board order, as the API names them. */
export const API_STAGES = workflow.statuses.map(({ id }) => id)

export const API_PAGE = { defaultLimit: 50, maxLimit: 100 } as const

export type ApiRequester = { kind: 'member'; id: string; name: string } | { kind: 'contact'; name: string; email: string }

export type ApiRequest = {
  id: string
  number: number
  /** How the request is named outside STL Quest, such as `SQ-42` in a slicer or a webhook. */
  tag: string
  name: string
  quantity: number
  notes?: string
  sourceUrl?: string
  hasModel: boolean
  printType?: PrintType
  printer: { id: string; name: string } | null
  /** The material it names; null means the first material of its print type in **Settings → Consumables**. */
  material: { id: string } | null
  requester: ApiRequester
  /** How many of the request's copies are in each stage, every stage named, as a webhook's request carries them. */
  stages: Record<string, number>
  /** One copy's material and print time, the admin's adjustments included; null until both are known. */
  estimate: { material: number; materialUnit: 'g' | 'ml'; printMinutes: number } | null
  /** When it was archived, or null while it is on the board. */
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

/** A request as the API shows it to the admin a token acts as. */
export function apiRequest(request: PublicPrintRequest): ApiRequest {
  const estimate = requestPrintEstimate(request)
  return {
    id: request.id,
    number: request.number,
    tag: requestTag(request.number),
    name: request.name,
    quantity: request.quantity,
    ...(request.notes && { notes: request.notes }),
    ...(request.sourceUrl && { sourceUrl: request.sourceUrl }),
    hasModel: request.hasFile,
    ...(request.printType && { printType: request.printType }),
    printer: request.printer ? { id: request.printer.id, name: request.printer.name } : null,
    material: request.material,
    requester: request.contact
      ? { kind: 'contact', name: request.contact.name, email: request.contact.email }
      : { kind: 'member', id: request.requesterId, name: request.requesterName },
    stages: Object.fromEntries(API_STAGES.map((stage) => [stage, request.counts[stage] ?? 0])),
    estimate:
      estimate?.material !== undefined && estimate.minutes !== undefined
        ? { material: estimate.material, materialUnit: estimate.materialUnit, printMinutes: estimate.minutes }
        : null,
    archivedAt: request.archivedAt === undefined ? null : new Date(request.archivedAt).toISOString(),
    createdAt: new Date(request.createdAt).toISOString(),
    updatedAt: new Date(request.updatedAt).toISOString(),
  }
}

/**
 * One page of requests, newest first: those with a copy in `stage` when it is given, after `offset` of them. The total
 * counts every request the filter matches.
 */
export function apiRequestPage(
  requests: PublicPrintRequest[],
  { stage, limit, offset }: { stage?: string; limit: number; offset: number },
) {
  const matching = requests
    .filter((request) => !stage || (request.counts[stage] ?? 0) > 0)
    .sort((a, b) => b.createdAt - a.createdAt || b.number - a.number)
  return { data: matching.slice(offset, offset + limit).map(apiRequest), total: matching.length }
}
