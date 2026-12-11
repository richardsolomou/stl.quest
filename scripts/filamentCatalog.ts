import { normalizedWords } from '../src/core/orders/orderText'
import { spoolmanDbStem, type SpoolmanCatalogue } from '../src/core/spoolman'
import { encodePath, normalizeBrand, slug } from './resinCatalog'

export type FilamentCatalogSource = {
  id: string
  webRepository: string
  revision: string
  catalogPath: string
}

export type FilamentColor = { hex: string; names: { en: string }; code?: string }

/** A colour as parsing finds it, with the SpoolmanDB ID stems of every entry it was gathered from. */
type ParsedColor = FilamentColor & { spoolmanIds: string[] }

export type GeneratedFilamentPreset = {
  id: string
  brand: string
  name: string
  type?: string
  densityGramsPerCm3?: number
  /** The colours the manufacturer sells it in. */
  colors?: FilamentColor[]
  source: { id: string; url: string }
}

type ParsedPreset = Omit<GeneratedFilamentPreset, 'colors'> & { colors?: ParsedColor[] }

type SpoolmanFilament = {
  name: string
  material: string
  density?: number
  colors?: { name: string; hex?: string }[]
  pattern?: string
  translucent?: boolean
  glow?: boolean
  multi_color_direction?: string
}

type SpoolmanFile = { manufacturer: string; filaments: SpoolmanFilament[] }

/** Display patches by preset ID, which they never change, so workspaces keep the presets they chose. */
export type FilamentPatches = Record<string, Partial<Pick<GeneratedFilamentPreset, 'name'>>>

/**
 * Reads SpoolmanDB: one file per manufacturer, each product named by a template such as "Matte {color_name}" and repeated
 * per spool size or diameter. Each product becomes "<line> <material>" (or just the line when it already names the
 * material) and gathers the colours of every entry for it. A manufacturer can list several products under one template,
 * such as a basic, a marble, and a gradient "{color_name}" PLA; the attributes that tell them apart prefix the name
 * ("Marble PLA"), and the product with none of them keeps the plain name and ID.
 */
export function parseSpoolmanFilaments(files: { path: string; contents: string }[], source: FilamentCatalogSource) {
  const entries = files.flatMap((file) => {
    const { manufacturer, filaments } = JSON.parse(file.contents) as SpoolmanFile
    const brand = normalizeBrand(manufacturer)
    if (!brand || !Array.isArray(filaments)) return []
    return filaments.flatMap((filament) => {
      const line = productLine(filament.name)
      const material = filament.material.trim()
      const name = line.toLocaleLowerCase().includes(material.toLocaleLowerCase()) ? line : `${line} ${material}`.trim()
      // A block holding one colour flagged differently describes that colour, so only a range of colours makes a product.
      const variant = (filament.colors?.length ?? 0) > 1 ? variantWords(filament, name) : []
      return name ? [{ file, manufacturer, filament, brand, material, name, variant }] : []
    })
  })
  const presets = new Map<string, ParsedPreset>()
  for (const { file, manufacturer, filament, brand, material, name: lineName, variant } of entries) {
    const siblings = entries.filter((entry) => entry.brand === brand && entry.name === lineName)
    const qualifier = variant.filter((word) => !siblings.every((sibling) => sibling.variant.includes(word)))
    const name = [...qualifier, lineName].join(' ')
    const id = `filament-${slug(`${brand}-${name}`)}`
    const colors = (filament.colors ?? []).flatMap((color) =>
      color.name && /^[0-9a-f]{6}/i.test(color.hex ?? '')
        ? [
            {
              hex: `#${color.hex!.slice(0, 6).toUpperCase()}`,
              names: { en: color.name },
              spoolmanIds: [spoolmanDbStem(manufacturer, filament.material, filament.name.replace('{color_name}', color.name))],
            },
          ]
        : [],
    )
    const existing = presets.get(id)
    if (existing) {
      existing.colors = mergeColors(existing.colors, colors)
      continue
    }
    presets.set(id, {
      id,
      brand,
      name,
      type: material,
      ...(filament.density && filament.density > 0 ? { densityGramsPerCm3: filament.density } : {}),
      ...(colors.length ? { colors: mergeColors(undefined, colors) } : {}),
      source: { id: source.id, url: `${source.webRepository}/blob/${source.revision}/${encodePath(file.path)}` },
    })
  }
  const sorted = [...presets.values()].sort(
    (first, second) => first.brand.localeCompare(second.brand) || first.name.localeCompare(second.name),
  )
  return {
    presets: sorted.map((preset) =>
      preset.colors ? { ...preset, colors: preset.colors.map(({ hex, names }) => ({ hex, names })) } : preset,
    ) as GeneratedFilamentPreset[],
    spoolman: spoolmanCatalogue(sorted),
  }
}

/**
 * What matching Spoolman filaments needs: each SpoolmanDB ID stem's product and colour, leaving out a stem two colours
 * share, and each product's brand, material, and name.
 */
function spoolmanCatalogue(presets: ParsedPreset[]): SpoolmanCatalogue {
  const found = new Map<string, [string, string][]>()
  for (const preset of presets)
    for (const color of preset.colors ?? [])
      for (const stem of new Set(color.spoolmanIds)) found.set(stem, [...(found.get(stem) ?? []), [preset.id, color.names.en]])
  return {
    colours: Object.fromEntries(
      [...found]
        .flatMap(([stem, owners]): [string, [string, string]][] => (owners.length === 1 ? [[stem, owners[0]]] : []))
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
    presets: Object.fromEntries(
      presets.flatMap((preset) => (preset.colors ? [[preset.id, [preset.brand, preset.type ?? '', preset.name]]] : [])),
    ),
  }
}

export function applyFilamentPatches(presets: GeneratedFilamentPreset[], patches: FilamentPatches) {
  for (const id of Object.keys(patches)) {
    if (!presets.some((preset) => preset.id === id)) throw new Error(`Filament patch for unknown preset ${id}`)
  }
  return presets.map((preset) => ({ ...preset, ...patches[preset.id] }))
}

/** One of Bambu Studio's `filaments_color_codes.json` entries: a product, a colour code, and its names and hex values. */
type ColourCodeEntry = { fila_type: string; fila_color_code: string; fila_color_name: { en?: string }; fila_color: string[] }

/**
 * Records a manufacturer's colour codes, as Bambu Studio lists them, on the catalogue colours they name. The two lists
 * name and colour some products differently, so a code joins the one colour found by the first of these that finds any:
 *
 * 1. the product's words, the English name, and the hex value all agree;
 * 2. the hex agrees and the product and name together hold the same words ("Glow PLA" Orange is "PLA Glow" Glow Orange);
 * 3. the product and name agree, as one product never sells two colours by one name, whatever hex each list gives it;
 * 4. the name and hex agree in the one product whose name holds every word of the catalogue's ("TPU-75A" is "TPU 75A (2.85mm)").
 *
 * A colour keeps only the codes found by the earliest rule that found any for it, and two such codes leave it without
 * either, since SpoolmanDB folds some products the manufacturer sells apart (Silk and Silk+ PLA).
 */
export function applyColourCodes(presets: GeneratedFilamentPreset[], brand: string, contents: string) {
  const { data } = JSON.parse(contents) as { data: ColourCodeEntry[] }
  const colours = presets.flatMap((preset) =>
    preset.brand === brand ? (preset.colors ?? []).map((colour) => ({ product: preset.name, colour })) : [],
  )
  const claims = new Map<FilamentColor, { rank: number; codes: Set<string> }>()
  for (const entry of data) {
    const hex = entry.fila_color[0]?.slice(0, 7).toUpperCase()
    const product = wordKey(entry.fila_type)
    const name = wordKey(entry.fila_color_name.en ?? '')
    const words = wordSet(`${entry.fila_type} ${entry.fila_color_name.en ?? ''}`)
    const sameProduct = (candidate: string) => wordKey(candidate) === product
    const rules: ((found: { product: string; colour: FilamentColor }) => boolean)[] = [
      (found) => sameProduct(found.product) && wordKey(found.colour.names.en) === name && found.colour.hex === hex,
      (found) => found.colour.hex === hex && sameWords(wordSet(`${found.product} ${found.colour.names.en}`), words),
      (found) => sameProduct(found.product) && wordKey(found.colour.names.en) === name,
      (found) =>
        found.colour.hex === hex &&
        wordKey(found.colour.names.en) === name &&
        [...wordSet(found.product)].every((word) => wordSet(entry.fila_type).has(word)),
    ]
    const rank = rules.findIndex((rule) => colours.some(rule))
    const found = rank === -1 ? [] : colours.filter(rules[rank])
    if (found.length !== 1) continue
    const claim = claims.get(found[0].colour)
    if (claim && claim.rank < rank) continue
    claims.set(found[0].colour, {
      rank,
      codes: (claim?.rank === rank ? claim.codes : new Set<string>()).add(entry.fila_color_code),
    })
  }
  return presets.map((preset) =>
    preset.colors?.some((colour) => claims.get(colour)?.codes.size === 1)
      ? {
          ...preset,
          colors: preset.colors.map((colour) => {
            const codes = claims.get(colour)?.codes
            return codes?.size === 1 ? { ...colour, code: [...codes][0] } : colour
          }),
        }
      : preset,
  )
}

const wordKey = (text: string) => normalizedWords(text).toSorted().join(' ')
const wordSet = (text: string) => new Set(normalizedWords(text))
const sameWords = (left: Set<string>, right: Set<string>) => left.size === right.size && [...left].every((word) => right.has(word))

/**
 * The words SpoolmanDB's product attributes add to a name that does not already say them. `finish` is left out: entries of
 * one product often differ only in whether they set it.
 */
function variantWords(filament: SpoolmanFilament, name: string) {
  const words = [
    filament.multi_color_direction === 'coaxial' && 'Dual Color',
    filament.multi_color_direction === 'longitudinal' && 'Gradient',
    filament.pattern && filament.pattern.charAt(0).toLocaleUpperCase() + filament.pattern.slice(1),
    filament.translucent === true && 'Translucent',
    filament.glow === true && 'Glow',
  ].filter((word): word is string => Boolean(word))
  return words.filter((word) => !name.toLocaleLowerCase().includes(word.toLocaleLowerCase()))
}

function productLine(template: string) {
  return template
    .replace('{color_name}', '')
    .replace(/\(NFC\)/gi, '')
    .replace(/[™®]/g, '')
    .replace(/\s+-\s*$|^\s*-\s+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function mergeColors(current: ParsedColor[] | undefined, added: ParsedColor[]) {
  const colors = [...(current ?? [])]
  for (const color of added) {
    const existing = colors.find(({ names }) => names.en === color.names.en)
    if (existing) existing.spoolmanIds.push(...color.spoolmanIds)
    else colors.push({ ...color, spoolmanIds: [...color.spoolmanIds] })
  }
  return colors.length ? colors : undefined
}
