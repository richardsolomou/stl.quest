import { consumablesOfKind, type Consumable, type FilamentConsumable, type ResinConsumable } from '../core/consumables'
import { normalizeRequestQuantity } from '../core/request'
import { namedRequestMaterial } from '../core/requestMaterial'
import type { PrintType, PublicPrintRequest } from '../core/types'

export type RequestEditorValues = {
  name: string
  quantity: string
  notes: string
  sourceUrl: string
  printType: PrintType | ''
  printerId: string
  /** Empty for the first active material of the print type. */
  materialId: string
  estimatedMaterial: string
  estimatedMinutes: string
}

export function requestEditorValues(request: PublicPrintRequest): RequestEditorValues {
  return {
    name: request.name,
    quantity: String(request.quantity),
    notes: request.notes ?? '',
    sourceUrl: request.sourceUrl ?? '',
    printType: request.printType ?? '',
    printerId: request.printer?.id ?? '',
    materialId: request.material?.id ?? '',
    estimatedMaterial: request.estimatedMaterialOverride?.toString() ?? '',
    estimatedMinutes: request.estimatedPrintMinutesOverride?.toString() ?? '',
  }
}

/** The model the editor will save: `cleared` drops the stored one, `file` puts a newly picked one in its place. */
export type StagedModel = { cleared: boolean; file?: File }

export const UNCHANGED_MODEL: StagedModel = { cleared: false }

/** What the dialog shows where the model goes. */
export function stagedModelState(request: Pick<PublicPrintRequest, 'hasFile'>, staged: StagedModel) {
  if (staged.file) return 'staged'
  if (request.hasFile && !staged.cleared) return 'stored'
  return 'empty'
}

/** A print that arrived with a model has to leave the editor with one, so saving waits for the replacement. */
export function stagedModelIncomplete(request: Pick<PublicPrintRequest, 'hasFile'>, staged: StagedModel) {
  return request.hasFile && staged.cleared && !staged.file
}

export function requestEditorDirty(request: PublicPrintRequest, values: RequestEditorValues, staged: StagedModel = UNCHANGED_MODEL) {
  const original = requestEditorValues(request)
  return (
    request.canEdit &&
    (staged.cleared ||
      staged.file !== undefined ||
      values.name !== original.name ||
      Number(values.quantity) !== request.quantity ||
      values.notes !== original.notes ||
      values.sourceUrl !== original.sourceUrl ||
      values.printType !== original.printType ||
      values.printerId !== original.printerId ||
      values.materialId !== original.materialId ||
      values.estimatedMaterial !== original.estimatedMaterial ||
      values.estimatedMinutes !== original.estimatedMinutes)
  )
}

export function requestChangedFields(request: PublicPrintRequest, values: RequestEditorValues) {
  const original = requestEditorValues(request)
  return [
    values.name.trim() !== original.name ? 'name' : undefined,
    normalizeRequestQuantity(values.quantity, request.quantity) !== request.quantity ? 'quantity' : undefined,
    values.notes.trim() !== original.notes ? 'notes' : undefined,
    values.sourceUrl.trim() !== original.sourceUrl ? 'source_url' : undefined,
    values.printType !== original.printType ? 'print_type' : undefined,
    values.printerId !== original.printerId ? 'printer' : undefined,
    values.materialId !== original.materialId ? 'material' : undefined,
    values.estimatedMaterial !== original.estimatedMaterial ? 'estimated_material' : undefined,
    values.estimatedMinutes !== original.estimatedMinutes ? 'estimated_time' : undefined,
  ].filter((field): field is string => field !== undefined)
}

export function requestUpdateData(workspaceSlug: string, request: PublicPrintRequest, values: RequestEditorValues, isAdmin: boolean) {
  if (!values.printType) return undefined
  const originalPrintType = request.printType ?? ''
  const original = requestEditorValues(request)
  return {
    workspaceSlug,
    id: request.id,
    name: values.name.trim() || request.name,
    quantity: normalizeRequestQuantity(values.quantity, request.quantity),
    notes: values.notes.trim(),
    sourceUrl: values.sourceUrl.trim(),
    requestedPrintType: isAdmin
      ? values.printerId
        ? undefined
        : values.printType
      : values.printType !== originalPrintType
        ? values.printType
        : undefined,
    printerId: isAdmin ? values.printerId || null : undefined,
    ...(isAdmin && values.materialId !== original.materialId ? { materialId: values.materialId || null } : {}),
    ...(values.estimatedMaterial === original.estimatedMaterial
      ? {}
      : { estimatedMaterialOverride: positiveNumber(values.estimatedMaterial) }),
    ...(values.estimatedMinutes === original.estimatedMinutes
      ? {}
      : { estimatedPrintMinutesOverride: positiveNumber(values.estimatedMinutes) }),
  }
}

function positiveNumber(value: string) {
  if (!value.trim()) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** One choice of the request's material picker. The default choice has no `id` and names the material it stands for, if any. */
export type RequestMaterialOption =
  | { id: string; material: ResinConsumable | FilamentConsumable }
  | { id?: undefined; material?: ResinConsumable | FilamentConsumable }

/**
 * The material picker's choices: the default first, so a request can always go back to it, then each active material of
 * the print type, then the stored one if it was archived since. None when there is nothing to pick or to clear.
 */
export function requestMaterialOptions(library: Consumable[], printType: PrintType, materialId: string): RequestMaterialOption[] {
  const materials = consumablesOfKind(library, printType)
  const stored = namedRequestMaterial(library, printType, materialId)
  const archived = stored?.archived ? stored : undefined
  if (!materials.length && !archived) return []
  return [
    { material: materials[0] },
    ...materials.map((material) => ({ id: material.id, material })),
    ...(archived ? [{ id: archived.id, material: archived }] : []),
  ]
}
