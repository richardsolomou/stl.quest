import { isTessellatedFormat, meshKey, modelFormat, previewKey, stripModelExtension, thumbnailKey } from './assetKeys'

export const MIN_REQUEST_QUANTITY = 1
export const MAX_REQUEST_QUANTITY = 50
/** The most cards one bulk board action takes, so selecting a whole busy stage still goes through as one change. */
export const MAX_BULK_CARDS = 1_000
export const MAX_REQUEST_NAME_LENGTH = 120
export const MAX_REQUEST_NOTES_LENGTH = 2_000
export const MAX_REQUEST_SOURCE_URL_LENGTH = 500
export const MAX_REQUEST_PRINTER_ID_LENGTH = 100
export const MAX_REQUEST_MATERIAL_ID_LENGTH = 100

export type RequestUpdateFields = {
  name?: string
  quantity?: number
  notes?: string
  sourceUrl?: string
  sourceImageUrl?: string | null
  requestedPrintType?: PrintType | null
  printerId?: string | null
  /** Only an admin changes it; null goes back to the first active material of the print type. */
  materialId?: string | null
  estimatedMaterialOverride?: number | null
  estimatedPrintMinutesOverride?: number | null
}

/**
 * The repository refusing a quantity edit inside its transaction: below the copies already past the first stage, or
 * after copies moved since the edit read them. The reason names the workspace message the service answers with.
 */
export class QuantityEditRefused extends Error {
  constructor(readonly reason: 'quantityBelowStarted' | 'copiesMovedDuringQuantityChange') {
    super(reason)
    this.name = 'QuantityEditRefused'
  }
}

export function normalizeRequestQuantity(value: unknown, fallback = MIN_REQUEST_QUANTITY) {
  const quantity = Math.round(Number(value) || fallback)
  return Math.min(MAX_REQUEST_QUANTITY, Math.max(MIN_REQUEST_QUANTITY, quantity))
}

export function validRequestQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_REQUEST_QUANTITY && value <= MAX_REQUEST_QUANTITY
}

export function validSourceUrl(value: string) {
  if (value.length > MAX_REQUEST_SOURCE_URL_LENGTH) return false
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

export function requestAssetPaths(request: {
  filePath?: string
  previewPath?: string
  meshPath?: string
  thumbnailPath?: string
  sourceImagePath?: string
}) {
  return [request.filePath, request.previewPath, request.meshPath, request.thumbnailPath, request.sourceImagePath].filter(
    (value): value is string => !!value,
  )
}

/**
 * Whether a stored file still belongs to the request: one it records, or one a pass over its model writes. A file a pass
 * wrote for a model the request no longer holds belongs to nothing once that pass's outcome goes unrecorded.
 */
export function requestKeepsAsset(request: Parameters<typeof requestAssetPaths>[0] | undefined, key: string) {
  if (!request) return false
  if (requestAssetPaths(request).includes(key)) return true
  if (!request.filePath) return false
  // Only a CAD model's pass tessellates a mesh.
  const mesh = isTessellatedFormat(modelFormat(request.filePath)) ? [meshKey(request.filePath)] : []
  return [thumbnailKey(request.filePath, 'image/png'), previewKey(request.filePath), ...mesh].includes(key)
}

/**
 * The full mesh behind a request, which the viewer, slicer links, and plates read: its model, or for a CAD model the STL
 * tessellated from it once there is one.
 */
export function requestMeshPath(request: { filePath?: string; meshPath?: string }) {
  if (!request.filePath) return undefined
  return isTessellatedFormat(modelFormat(request.filePath)) ? request.meshPath : request.filePath
}

/**
 * Whether a print's full mesh can be shown: a mesh file always can, and a CAD model can once the asset worker has
 * tessellated it. A failed conversion says why, since only an unreadable model is fixed by exporting it again: one over
 * the conversion size limit needs an STL instead, and one storage could not serve converts once storage is back.
 */
export function requestMeshState(request: {
  hasMesh: boolean
  estimateGeometryStatus?: AssetGenerationJob['status']
  estimateGeometryFailure?: AssetGenerationFailureKind
}) {
  if (request.hasMesh) return 'ready'
  if (request.estimateGeometryStatus !== 'failed') return 'converting'
  if (request.estimateGeometryFailure === 'too_large') return 'too_large'
  return request.estimateGeometryFailure === 'storage' || request.estimateGeometryFailure === 'quota' ? 'storage' : 'failed'
}
export type RequestMeshState = ReturnType<typeof requestMeshState>

/** The name the STL tessellated from a CAD model is saved as. */
export function requestMeshFileName(fileName: string) {
  return `${stripModelExtension(fileName)}.stl`
}

/**
 * What saving a print with `sourceUrl` does to its cover: a new link replaces the cover with whatever that link
 * resolves to, and the same link only fills one in while the print has none, so a supplied cover survives a save.
 */
export function sourceCoverChange(
  current: { sourceUrl?: string; sourceImageUrl?: string; sourceImagePath?: string },
  sourceUrl: string | undefined,
): 'replace' | 'fill' | 'keep' {
  if (sourceUrl === undefined) return 'keep'
  if (sourceUrl.trim() !== (current.sourceUrl ?? '')) return 'replace'
  return current.sourceImageUrl || current.sourceImagePath ? 'keep' : 'fill'
}

// A model can be put on a print — its first one or a replacement — while the requester may still edit
// the print and storage can take writes.
export function canAttachModel(request: { canEdit: boolean }, uploadsEnabled: boolean) {
  return request.canEdit && uploadsEnabled
}

export function validRequestUpdate(fields: unknown): fields is RequestUpdateFields {
  if (!fields || typeof fields !== 'object') return false
  const update = fields as Record<keyof RequestUpdateFields, unknown>
  return (
    (update.name === undefined ||
      (typeof update.name === 'string' && !!update.name.trim() && update.name.length <= MAX_REQUEST_NAME_LENGTH)) &&
    (update.notes === undefined || (typeof update.notes === 'string' && update.notes.length <= MAX_REQUEST_NOTES_LENGTH)) &&
    (update.sourceUrl === undefined ||
      (typeof update.sourceUrl === 'string' && (update.sourceUrl.trim() === '' || validSourceUrl(update.sourceUrl.trim())))) &&
    (update.sourceImageUrl === undefined ||
      update.sourceImageUrl === null ||
      (typeof update.sourceImageUrl === 'string' && validSourceUrl(update.sourceImageUrl))) &&
    (update.requestedPrintType === undefined ||
      update.requestedPrintType === null ||
      update.requestedPrintType === 'resin' ||
      update.requestedPrintType === 'filament') &&
    (update.printerId === undefined ||
      update.printerId === null ||
      (typeof update.printerId === 'string' && update.printerId.length <= MAX_REQUEST_PRINTER_ID_LENGTH)) &&
    (update.materialId === undefined ||
      update.materialId === null ||
      (typeof update.materialId === 'string' && update.materialId.length <= MAX_REQUEST_MATERIAL_ID_LENGTH)) &&
    (update.quantity === undefined || validRequestQuantity(update.quantity)) &&
    validOptionalEstimate(update.estimatedMaterialOverride) &&
    validOptionalEstimate(update.estimatedPrintMinutesOverride)
  )
}

function validOptionalEstimate(value: unknown) {
  return value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1_000_000)
}
import type { AssetGenerationFailureKind, AssetGenerationJob, PrintType } from './types'

/** How a request is named outside STL Quest, such as in a slicer's object list, so plate objects can be traced back to it. */
export function requestTag(number: number) {
  return `SQ-${number}`
}

/** The request number of the one `SQ-<n>` tag in a job or file name, as downloads and plate files from STL Quest carry. */
export function taggedRequestNumber(name?: string) {
  const tags = [...new Set([...(name ?? '').matchAll(/(?<![\p{L}\p{N}])SQ-(\d{1,9})(?!\p{N})/giu)].map((match) => Number(match[1])))]
  return tags.length === 1 ? tags[0] : undefined
}

/** The name a downloaded model is saved as: its file name behind the request's tag, unless it already starts with it. */
export function taggedFileName(number: number, fileName: string) {
  const tag = requestTag(number)
  return fileName.startsWith(`${tag} `) ? fileName : `${tag} ${fileName}`
}
