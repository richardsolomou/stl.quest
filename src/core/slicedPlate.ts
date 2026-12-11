import { Unzip, UnzipInflate, unzipSync } from 'fflate'

/**
 * What a sliced plate used, read from the slicer's own export: each labelled object's filament weighed from the
 * extrusion inside its `start printing object` blocks, and everything extruded outside them (purge, prime tower,
 * flushing) kept apart as overhead. Bambu Studio and OrcaSlicer label objects this way in `.gcode.3mf` and plain G-code.
 * Each object's time is estimated from the same blocks: every move's length at its commanded feed rate, plus dwells, with
 * no acceleration, so it only weighs objects against each other and never stands in for the plate's own time. Time
 * outside every object goes to the objects like the purge of the slot it was spent on.
 */

export type SlicedFilament = {
  /** 0-based, the `T` index the G-code selects it by. */
  slot: number
  type?: string
  /** `#RRGGBB`. */
  color?: string
  /** g/cm³. */
  density: number
  /** mm. */
  diameter: number
  slicerGrams?: number
}

export type SlicedObject = {
  /** The slicer's label ID. */
  id: string
  /** Absent in plain G-code, which carries only label IDs. */
  name?: string
  /** Per filament slot. */
  grams: number[]
  /**
   * Estimated from its moves' lengths and feed rates, without acceleration, plus its share of each slot's time outside
   * every object, shared like that slot's purge; only good for weighing objects against each other.
   */
  seconds: number
}

export type SlicedPlate = {
  /** The plate's number in the file, 1-based. */
  index: number
  objects: SlicedObject[]
  /** Grams per slot extruded outside every object; the final retraction can leave it a hair below zero. */
  overhead: number[]
  /** Only the filaments the plate uses. */
  filaments: SlicedFilament[]
  /** The slicer's own plate total. */
  slicerGrams?: number
  /** The slicer's print time prediction. */
  minutes?: number
  /**
   * For a print that stopped at a progress, what each object (in `objects` order) and the overhead had used by then,
   * per slot, and how long each had taken: everything before the G-code's `M73 P` progress markers passed it. The slicer prints layer by
   * layer, so an object shorter than where the print stopped is whole and a taller one is cut at that height. Absent
   * when the G-code has no progress markers.
   */
  printed?: { objects: Pick<SlicedObject, 'grams' | 'seconds'>[]; overhead: number[] }
}

export class SlicedFileError extends Error {}

const MAX_ENTRIES = 4096
const PLATE_GCODE = /^Metadata\/plate_(\d+)\.gcode$/
const SLICE_INFO = 'Metadata/slice_info.config'
const CHUNK = 1 << 20
/** Compressed bytes inflated at a time; deflate expands at most ~1032×, so this bounds each inflated chunk too. */
const INFLATE_CHUNK = 16 << 10
const MAX_INFLATED_CHUNK = 32 << 20
/** All the G-code and slice info read, a few times the G-code a full plate at `MAX_SLICED_FILE_BYTES` compresses from. */
const MAX_SLICED_INFLATED_BYTES = 512 << 20
const MAX_SLICE_INFO_BYTES = 8 << 20
const MAX_LINE_LENGTH = 1 << 20
/** Nominal PLA, for G-code that never states its filament. */
const DEFAULT_DENSITY = 1.24
const DEFAULT_DIAMETER = 1.75
/**
 * More filament slots than any Bambu Studio or OrcaSlicer printer loads (an H2D's four AMS units and eight AMS HTs
 * plus two external spools come to 26), so a file declaring more is not one they sliced.
 */
const MAX_SLOTS = 64
/** Well past the objects a plate holds, so labels can't grow the per-object sums without end. */
const MAX_LABELLED_OBJECTS = 4096

/**
 * Reads a Bambu Studio or OrcaSlicer `.gcode.3mf` (every plate G-code it holds) or a plain `.gcode`, and with
 * `stoppedAt`, a print's progress in percent, also what it had printed by then.
 */
export function readSlicedFile(bytes: Uint8Array, fileName: string, stoppedAt?: number): SlicedPlate[] {
  if (isZip(bytes)) return readArchive(bytes, stoppedAt)
  if (!/\.g(code)?$/i.test(fileName)) throw new SlicedFileError('not a sliced file')
  const reader = new GcodeReader(stoppedAt)
  const decoder = new TextDecoder()
  for (let offset = 0; offset < bytes.length; offset += CHUNK)
    reader.push(decoder.decode(bytes.subarray(offset, offset + CHUNK), { stream: true }))
  reader.push(decoder.decode())
  return [reader.plate(1)]
}

function isZip(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4
}

function readArchive(bytes: Uint8Array, stoppedAt?: number) {
  let directoryEntries = 0
  /** What the central directory says is left to inflate of each entry read. */
  const unclaimed = new Map<string, number>()
  let entries = 0
  const readers = new Map<number, GcodeReader>()
  let sliceInfo: string | undefined
  try {
    // Streaming inflation reads local members only, so the central directory is checked separately for a whole
    // archive, and its sizes refuse an honest bomb before anything inflates.
    unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (++directoryEntries > MAX_ENTRIES) throw new SlicedFileError('too many archive entries')
        if (!PLATE_GCODE.test(name) && name !== SLICE_INFO) return false
        unclaimed.set(name, (unclaimed.get(name) ?? 0) + originalSize)
        if ((unclaimed.get(SLICE_INFO) ?? 0) > MAX_SLICE_INFO_BYTES) throw new SlicedFileError('slice info too large')
        if ([...unclaimed.values()].reduce((total, size) => total + size) > MAX_SLICED_INFLATED_BYTES)
          throw new SlicedFileError('sliced file inflates too large')
        return false
      },
    })
    const archive = new Unzip((entry) => {
      if (++entries > MAX_ENTRIES) throw new SlicedFileError('too many archive entries')
      const plate = PLATE_GCODE.exec(entry.name)
      if (!plate && entry.name !== SLICE_INFO) return
      const decoder = new TextDecoder()
      const reader = plate ? new GcodeReader(stoppedAt) : undefined
      if (plate) readers.set(Number(plate[1]), reader!)
      let text = ''
      entry.ondata = (error, chunk, final) => {
        if (error) throw error
        // Headers can lie about sizes, so what actually inflates is held to what the directory claimed.
        const left = (unclaimed.get(entry.name) ?? 0) - chunk.length
        if (chunk.length > MAX_INFLATED_CHUNK || left < 0) throw new SlicedFileError('sliced file inflates past its headers')
        unclaimed.set(entry.name, left)
        const decoded = decoder.decode(chunk, { stream: !final })
        if (reader) reader.push(decoded)
        else text += decoded
        if (final && !reader) sliceInfo = text
      }
      entry.start()
    })
    archive.register(UnzipInflate)
    for (let offset = 0; offset < bytes.length; offset += INFLATE_CHUNK)
      archive.push(bytes.subarray(offset, offset + INFLATE_CHUNK), offset + INFLATE_CHUNK >= bytes.length)
  } catch (error) {
    if (error instanceof SlicedFileError) throw error
    throw new SlicedFileError('unreadable archive', { cause: error })
  }
  if (entries !== directoryEntries) throw new SlicedFileError('incomplete archive')
  if (readers.size === 0) throw new SlicedFileError('no sliced plate')
  const info = sliceInfo === undefined ? new Map<number, PlateInfo>() : plateInfo(sliceInfo)
  return [...readers].sort(([left], [right]) => left - right).map(([index, reader]) => reader.plate(index, info.get(index)))
}

type PlateInfo = {
  objects: { id: string; name: string; skipped: boolean }[]
  filaments: { slot: number; type?: string; color?: string; usedGrams?: number }[]
  weight?: number
  predictionSeconds?: number
}

function plateInfo(xml: string) {
  const plates = new Map<number, PlateInfo>()
  for (const [, body] of xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
    const metadata = new Map(
      [...body.matchAll(/<metadata\s([^>]*?)\/?>/g)]
        .map(([, attributes]) => attributesOf(attributes))
        .map((entry) => [entry.key, entry.value]),
    )
    const index = Number(metadata.get('index'))
    if (!Number.isInteger(index)) continue
    plates.set(index, {
      objects: [...body.matchAll(/<object\s([^>]*?)\/?>/g)].map(([, attributes]) => {
        const object = attributesOf(attributes)
        return { id: object.identify_id ?? '', name: object.name ?? '', skipped: object.skipped === 'true' }
      }),
      filaments: [...body.matchAll(/<filament\s([^>]*?)\/?>/g)].map(([, attributes]) => {
        const filament = attributesOf(attributes)
        return {
          slot: Number(filament.id) - 1,
          type: filament.type || undefined,
          color: filament.color || undefined,
          usedGrams: finite(filament.used_g),
        }
      }),
      weight: finite(metadata.get('weight')),
      predictionSeconds: finite(metadata.get('prediction')),
    })
  }
  return plates
}

function attributesOf(text: string): Record<string, string | undefined> {
  return Object.fromEntries([...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, name, value]) => [name, decodeXml(value)]))
}

function decodeXml(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, code: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (code[0] !== '#') return named[code.toLowerCase()] ?? entity
    const point = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))
    return Number.isInteger(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
}

function finite(value: string | undefined) {
  const number = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(number) ? number : undefined
}

/** Millimetres of filament per object and slot, outside every object, and the seconds of each, as read so far. */
type ReaderSnapshot = {
  objects: Map<string, number[]>
  overhead: number[]
  seconds: Map<string, number>
  overheadSeconds: number[]
}

/**
 * Each object with its share of every slot's time outside the objects, shared like that slot's purge: by the object's
 * grams on the slot, or by its grams across every slot when no object used the slot. Time no object can take is left out,
 * and so is all of it when no object's own moves were timed, so the plate still falls back to material.
 */
function withOverheadTime(objects: Pick<SlicedObject, 'grams' | 'seconds'>[], overheadSeconds: number[]) {
  const total = (values: number[]) => values.reduce((sum, value) => sum + Math.max(0, value), 0)
  if (!(total(objects.map((object) => object.seconds)) > 0)) return objects.map(({ grams, seconds }) => ({ grams, seconds }))
  const weights = objects.map(({ grams }) => total(grams))
  const seconds = objects.map((object) => object.seconds)
  overheadSeconds.forEach((time, slot) => {
    // A progress snapshot copies the sparse list, so a slot with no time yet reads as undefined.
    if (!(time > 0)) return
    const onSlot = objects.map(({ grams }) => Math.max(0, grams[slot] ?? 0))
    const shares = total(onSlot) > 0 ? onSlot : weights
    const sum = total(shares)
    if (sum > 0) shares.forEach((share, position) => (seconds[position] += (time * share) / sum))
  })
  return objects.map(({ grams }, position) => ({ grams, seconds: seconds[position] }))
}

/** Sums one plate's extrusion in millimetres of filament per object and slot as its lines arrive, a chunk at a time. */
class GcodeReader {
  private rest = ''
  private relative = false
  private lastE = 0
  private slot = 0
  private label: string | undefined
  private readonly objects = new Map<string, number[]>()
  private readonly overhead: number[] = []
  private readonly overheadSeconds: number[] = []
  private readonly seconds = new Map<string, number>()
  private relativeMoves = false
  private position = { x: 0, y: 0, z: 0 }
  /** mm/min, modal; moves before the first `F` take no time. */
  private feed = 0
  private densities: number[] = []
  private diameters: number[] = []
  private types: string[] = []
  private colors: string[] = []
  private totalGrams?: number
  private estimatedMinutes?: number
  private progressMarked = false
  private printed?: ReaderSnapshot

  constructor(private readonly stoppedAt?: number) {}

  push(text: string) {
    const lines = (this.rest + text).split('\n')
    this.rest = lines.pop() ?? ''
    if (this.rest.length > MAX_LINE_LENGTH) throw new SlicedFileError('G-code line too long')
    for (const line of lines) {
      if (line.length > MAX_LINE_LENGTH) throw new SlicedFileError('G-code line too long')
      this.line(line)
    }
  }

  plate(index: number, info?: PlateInfo): SlicedPlate {
    if (this.rest) this.line(this.rest)
    this.rest = ''
    const used = new Set(
      [...this.objects.values(), this.overhead].flatMap((lengths) => lengths.flatMap((length, slot) => (length ? [slot] : []))),
    )
    let slots = 1
    for (const slot of used) slots = Math.max(slots, slot + 1)
    const grams = (lengths: number[]) => Array.from({ length: slots }, (_, slot) => (lengths[slot] ?? 0) * this.gramsPerMm(slot))
    const named = info?.objects.filter(({ skipped }) => !skipped)
    const skipped = new Set(info?.objects.filter((object) => object.skipped).map(({ id }) => id))
    const ids = [
      ...(named?.map(({ id }) => id) ?? []),
      ...[...this.objects.keys()].filter((id) => !named?.some((object) => object.id === id) && !skipped.has(id)),
    ]
    const filaments = info?.filaments.length
      ? info.filaments.map(({ slot, type, color, usedGrams }) => this.filament(slot, type, color, usedGrams))
      : [...used].sort((left, right) => left - right).map((slot) => this.filament(slot, this.types[slot], this.colors[slot]))
    const current: ReaderSnapshot = {
      objects: this.objects,
      overhead: this.overhead,
      seconds: this.seconds,
      overheadSeconds: this.overheadSeconds,
    }
    const timed = ({ objects, seconds, overheadSeconds }: ReaderSnapshot) =>
      withOverheadTime(
        ids.map((id) => ({ grams: grams(objects.get(id) ?? []), seconds: seconds.get(id) ?? 0 })),
        overheadSeconds,
      )
    return {
      index,
      objects: timed(current).map((object, position) => ({
        id: ids[position],
        ...(named && { name: named.find(({ id }) => id === ids[position])?.name }),
        ...object,
      })),
      overhead: grams(this.overhead),
      filaments,
      ...optional('slicerGrams', info?.weight ?? this.totalGrams),
      ...optional('minutes', info?.predictionSeconds !== undefined ? info.predictionSeconds / 60 : this.estimatedMinutes),
      ...(this.stoppedAt !== undefined &&
        this.progressMarked && {
          printed: { objects: timed(this.printed ?? current), overhead: grams((this.printed ?? current).overhead) },
        }),
    }
  }

  private filament(slot: number, type?: string, color?: string, slicerGrams?: number): SlicedFilament {
    return {
      slot,
      ...optional('type', type || undefined),
      ...optional('color', color || undefined),
      density: this.densities[slot] ?? this.densities[0] ?? DEFAULT_DENSITY,
      diameter: this.diameters[slot] ?? this.diameters[0] ?? DEFAULT_DIAMETER,
      ...optional('slicerGrams', slicerGrams),
    }
  }

  private gramsPerMm(slot: number) {
    const { density, diameter } = this.filament(slot)
    return (Math.PI * (diameter / 2) ** 2 * density) / 1000
  }

  private line(raw: string) {
    const line = raw.trim()
    if (line.startsWith(';')) return this.comment(line)
    const code = line.split(';', 1)[0].trim()
    const command = code.split(/\s/, 1)[0].toUpperCase()
    if (command === 'M82') this.relative = false
    else if (command === 'M83') this.relative = true
    else if (command === 'G90') this.relativeMoves = false
    else if (command === 'G91') this.relativeMoves = true
    else if (command === 'M73') {
      const progress = /\sP(\d+(?:\.\d+)?)/i.exec(code)
      if (progress) this.progress(Number(progress[1]))
    } else if (command === 'G92') {
      const { E: e, X: x, Y: y, Z: z } = parameters(code)
      if (e !== undefined) this.lastE = e
      this.position = { x: x ?? this.position.x, y: y ?? this.position.y, z: z ?? this.position.z }
    } else if (/^G0*4$/.test(command)) {
      const { P: milliseconds, S: seconds } = parameters(code)
      // Marlin takes S over P when a dwell gives both.
      this.time(seconds ?? (milliseconds ?? 0) / 1000)
    } else if (/^T\d+$/.test(command)) {
      const tool = Number(command.slice(1))
      // Bambu firmware takes T255, T65279, and T65535 as commands rather than tools, so only a loaded slot switches.
      if (tool < (this.densities.length || MAX_SLOTS)) this.slot = tool
    } else if (/^G0*[0-3]$/.test(command)) {
      const values = parameters(code)
      const e = values.E
      const length = e === undefined ? 0 : this.relative ? e : e - this.lastE
      if (values.F !== undefined && values.F > 0) this.feed = values.F
      const distance = this.move(Number(command.slice(1)), values)
      if (this.feed > 0) this.time(((distance || Math.abs(length)) * 60) / this.feed)
      if (e === undefined) return
      if (!this.relative) this.lastE = e
      const lengths = this.label === undefined ? this.overhead : this.objectLengths(this.label)
      lengths[this.slot] = (lengths[this.slot] ?? 0) + length
    }
  }

  /** Moves the head to a `G0`–`G3` move's target and gives the path's length in mm: straight, or along an arc. */
  private move(kind: number, values: Partial<Record<string, number>>) {
    const from = this.position
    const target = (axis: 'x' | 'y' | 'z') => {
      const value = values[axis.toUpperCase()]
      if (value === undefined) return from[axis]
      return this.relativeMoves ? from[axis] + value : value
    }
    const to = { x: target('x'), y: target('y'), z: target('z') }
    this.position = to
    const rise = to.z - from.z
    if (kind < 2) return Math.hypot(to.x - from.x, to.y - from.y, rise)
    return Math.hypot(arcLength(from, to, kind === 2, values), rise)
  }

  /** Adds time to the object being printed, or outside every object to the overhead of the selected slot. */
  private time(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) return
    if (this.label === undefined) {
      this.overheadSeconds[this.slot] = (this.overheadSeconds[this.slot] ?? 0) + seconds
      return
    }
    if (!this.seconds.has(this.label) && this.seconds.size === MAX_LABELLED_OBJECTS) throw new SlicedFileError('too many objects')
    this.seconds.set(this.label, (this.seconds.get(this.label) ?? 0) + seconds)
  }

  /** The printer shows a marker's percent until the next one, so a print stopped at a percent got as far as the first marker past it. */
  private progress(percent: number) {
    this.progressMarked = true
    if (this.stoppedAt === undefined || this.printed || percent <= this.stoppedAt) return
    this.printed = {
      objects: new Map([...this.objects].map(([id, lengths]) => [id, [...lengths]])),
      overhead: [...this.overhead],
      seconds: new Map(this.seconds),
      overheadSeconds: [...this.overheadSeconds],
    }
  }

  private objectLengths(label: string) {
    let lengths = this.objects.get(label)
    if (!lengths) {
      if (this.objects.size === MAX_LABELLED_OBJECTS) throw new SlicedFileError('too many objects')
      this.objects.set(label, (lengths = []))
    }
    return lengths
  }

  private comment(line: string) {
    const start = /^;\s*start printing object, unique label id:\s*(\S+)/.exec(line)
    if (start) return void (this.label = start[1])
    if (/^;\s*stop printing object, unique label id:/.test(line)) return void (this.label = undefined)
    const setting = /^;\s*(filament_density|filament_diameter|filament_type|filament_colour)\s*[:=]\s*(.*)$/.exec(line)
    if (setting) {
      const [, key, value] = setting
      const list = value.split(/[,;]/, MAX_SLOTS + 1).map((item) => item.trim())
      if (list.length > MAX_SLOTS) throw new SlicedFileError('too many filament slots')
      if (key === 'filament_density') this.densities = list.map(Number)
      else if (key === 'filament_diameter') this.diameters = list.map(Number)
      else if (key === 'filament_type') this.types = list
      else this.colors = list
      return
    }
    const weight = /^;\s*total filament weight \[g\]\s*:\s*(.+)$/.exec(line)
    if (weight) return void (this.totalGrams = weight[1].split(',').reduce((sum, grams) => sum + (Number(grams) || 0), 0))
    const time = /total estimated time:\s*([^;]+)/.exec(line)
    if (time) this.estimatedMinutes = durationMinutes(time[1])
  }
}

/** A command's numeric parameters by upper-case letter, the first of each kept. */
function parameters(code: string) {
  const values: Partial<Record<string, number>> = {}
  for (const [, letter, value] of code.matchAll(/\s([A-Z])(-?\d*\.?\d+)/gi)) {
    const key = letter.toUpperCase()
    if (values[key] === undefined) values[key] = Number(value)
  }
  return values
}

/**
 * The length in the XY plane of a `G2` (clockwise) or `G3` arc from `from` to `to`, around the centre its `I`/`J`
 * offsets name, or of radius `R` (negative for the long way round). A full circle ends where it starts.
 */
function arcLength(
  from: { x: number; y: number },
  to: { x: number; y: number },
  clockwise: boolean,
  values: Partial<Record<string, number>>,
) {
  const chord = Math.hypot(to.x - from.x, to.y - from.y)
  if (values.I !== undefined || values.J !== undefined) {
    const centre = { x: from.x + (values.I ?? 0), y: from.y + (values.J ?? 0) }
    const radius = Math.hypot(from.x - centre.x, from.y - centre.y)
    const start = Math.atan2(from.y - centre.y, from.x - centre.x)
    const end = Math.atan2(to.y - centre.y, to.x - centre.x)
    let sweep = clockwise ? start - end : end - start
    sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
    if (chord < 1e-9) sweep = 2 * Math.PI
    return radius * sweep
  }
  if (values.R !== undefined && values.R !== 0) {
    const radius = Math.abs(values.R)
    const angle = 2 * Math.asin(Math.min(1, chord / (2 * radius)))
    return radius * (values.R < 0 ? 2 * Math.PI - angle : angle)
  }
  return chord
}

function durationMinutes(text: string) {
  const units: Record<string, number> = { d: 1440, h: 60, m: 1, s: 1 / 60 }
  let minutes = 0
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) minutes += Number(amount) * units[unit]
  return minutes || undefined
}

function optional<Key extends string, Value>(key: Key, value: Value | undefined) {
  return (value === undefined ? {} : { [key]: value }) as Partial<Record<Key, Value>>
}
