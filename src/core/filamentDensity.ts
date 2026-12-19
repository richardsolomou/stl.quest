import catalogue from '../../catalogs/filaments/catalog.generated.json'
import type { Consumable } from './consumables'

/** Each catalogued filament's density; only the server estimates, so browsers never load the catalogue for it. */
const DENSITIES = new Map(
  catalogue.presets.flatMap((preset) =>
    'densityGramsPerCm3' in preset && typeof preset.densityGramsPerCm3 === 'number'
      ? [[preset.id, preset.densityGramsPerCm3] as const]
      : [],
  ),
)

/** A library filament's density from its catalogue entry, when it was added from the catalogue. */
export function filamentDensity(material: Consumable | undefined) {
  return material?.kind === 'filament' && material.filamentPresetId ? DENSITIES.get(material.filamentPresetId) : undefined
}
