import { consumablesOfKind, type Consumable } from './consumables'
import { activeItems } from './inventory'
import type { PrinterProfile } from './types'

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
  rate_limited: 429,
  internal: 500,
} as const
export type ApiErrorCode = keyof typeof API_ERROR_CODES

/** The code of an error with this status, for errors the API did not name itself. */
export function apiErrorCode(status: number): ApiErrorCode {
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
