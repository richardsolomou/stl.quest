/**
 * A quoting preset: the slicer profiles an operator approved for estimating a print's time and material with a real
 * slicer engine. The optional slicer worker slices with them and only reports estimates back; it never makes the files
 * the operator prints, which stay in the operator's own slicer.
 */

/** The engines a slicer worker can run; each preset names the one its profiles were exported from. */
export const SLICER_ENGINES = ['orcaslicer'] as const
export type SlicerEngine = (typeof SLICER_ENGINES)[number]

/** The profiles a preset holds, as the engine exports them: the printer, the process, and the filament. */
export const QUOTING_PROFILE_KINDS = ['machine', 'process', 'filament'] as const
export type QuotingProfileKind = (typeof QUOTING_PROFILE_KINDS)[number]

export const MAX_QUOTING_PRESETS = 20
export const MAX_QUOTING_PRESET_NAME_LENGTH = 80
/** An exported engine profile is a few tens of kilobytes, even with its whole inheritance chain flattened into it. */
export const MAX_QUOTING_PROFILE_BYTES = 256 * 1024

export type QuotingPreset = {
  id: string
  name: string
  /** The printer it estimates for; without one it estimates for any filament printer that has no preset of its own. */
  printerId?: string
  engine: SlicerEngine
  /** Each profile as compact JSON of one object; the worker resolves an `inherits` against its engine's own profiles. */
  profiles: Record<QuotingProfileKind, string>
  /**
   * The SHA-256 of the preset's engine and profiles (see `quotingPresetDigestInput`), set by the service on every save.
   * An estimate holds the digest it was sliced with, so any change to the profiles makes it stale.
   */
  digest: string
  /** Kept so estimates that name it still resolve, but no longer used for new ones. */
  archived?: boolean
}

/**
 * JSON with every object's keys sorted, so the same settings always read the same however they were exported. Returns
 * undefined for anything that is not a JSON object.
 */
export function canonicalProfile(text: string): string | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isObject(value)) return undefined
  return JSON.stringify(sorted(value))
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  )
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** What a preset's digest is the SHA-256 of: its engine and its three canonical profiles, one per line. */
export function quotingPresetDigestInput(preset: Pick<QuotingPreset, 'engine' | 'profiles'>) {
  return [preset.engine, ...QUOTING_PROFILE_KINDS.map((kind) => preset.profiles[kind])].join('\n')
}

/** The hex SHA-256 of a preset's engine and profiles, through Web Crypto, which the browser and the server both have. */
export async function quotingPresetDigest(preset: Pick<QuotingPreset, 'engine' | 'profiles'>) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(quotingPresetDigestInput(preset)))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The preset a request is estimated with: the first active preset bound to its printer, else the first active preset
 * bound to no printer; never a preset bound to another printer.
 */
export function quotingPresetFor(request: { printerId?: string }, presets: QuotingPreset[]) {
  const active = presets.filter((preset) => !preset.archived)
  if (request.printerId) {
    const own = active.find((preset) => preset.printerId === request.printerId)
    if (own) return own
  }
  return active.find((preset) => preset.printerId === undefined)
}

/**
 * The earlier active preset that keeps `preset` from estimating anything: a request uses the first active preset for
 * its printer, so a later one for the same printer, or a later one for any printer, is never picked.
 */
export function quotingPresetShadowedBy(preset: QuotingPreset, presets: QuotingPreset[]) {
  if (preset.archived) return undefined
  const first = presets.find((other) => !other.archived && other.printerId === preset.printerId)
  return first && first.id !== preset.id ? first : undefined
}

/** The name an exported profile gives itself, when it has one. */
export function quotingProfileName(profile: string) {
  try {
    const parsed: unknown = JSON.parse(profile)
    const name = isObject(parsed) ? parsed.name : undefined
    return typeof name === 'string' && name.trim() ? name.trim() : undefined
  } catch {
    return undefined
  }
}

/** What one chosen profile file holds: its canonical profile, or why it cannot be one. */
export function readQuotingProfile(text: string): { profile: string } | { problem: 'unreadable' | 'tooLarge' } {
  const profile = canonicalProfile(text)
  if (profile === undefined) return { problem: 'unreadable' }
  if (new TextEncoder().encode(profile).length > MAX_QUOTING_PROFILE_BYTES) return { problem: 'tooLarge' }
  return { profile }
}
