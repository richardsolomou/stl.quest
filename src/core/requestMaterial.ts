import { consumablesOfKind, type Consumable, type FilamentConsumable, type ResinConsumable } from './consumables'
import type { PrintType } from './types'

export type RequestMaterialRefusal = 'unknown' | 'printType' | 'archived'

export type RequestMaterialCheck =
  | { ok: true; material: ResinConsumable | FilamentConsumable | undefined }
  | { ok: false; reason: RequestMaterialRefusal }

/**
 * Whether a request may name this material: one of the workspace's own consumables, of the request's print type, and
 * not archived. No material is always allowed and means the first active material of the print type. Every way a
 * request is made or changed checks its material here.
 */
export function validateRequestMaterial(
  workspace: { consumables: Consumable[] },
  printType: PrintType | undefined,
  materialId: string | null | undefined,
): RequestMaterialCheck {
  if (!materialId) return { ok: true, material: undefined }
  const material = workspace.consumables.find(({ id }) => id === materialId)
  if (!material) return { ok: false, reason: 'unknown' }
  if (!printType || material.kind !== printType) return { ok: false, reason: 'printType' }
  if (material.archived) return { ok: false, reason: 'archived' }
  return { ok: true, material }
}

/**
 * The material a request names while it still applies to its print type, archived or not: what the request shows as
 * chosen. A material of the other print type, left behind when its printer changed type, names nothing.
 */
export function namedRequestMaterial(consumables: Consumable[], printType: PrintType | undefined, materialId: string | undefined) {
  if (!printType || !materialId) return undefined
  const material = consumables.find(({ id }) => id === materialId)
  return material?.kind === printType ? material : undefined
}

/**
 * The material a request is made in: the one it names while that is still active and of its print type, otherwise the
 * first active material of the print type, as for a request that names none.
 */
export function requestMaterial(consumables: Consumable[], printType: PrintType, materialId: string | undefined) {
  const library = consumablesOfKind(consumables, printType)
  return library.find(({ id }) => id === materialId) ?? library[0]
}
