// Just enough PNG handling to check what the stores check: the pixel size, whether there is an alpha channel, and, for
// Google Play's 32-bit icon, adding an opaque alpha channel to the RGB file Chromium writes for an opaque page.
import zlib from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const RGB = 2
const RGBA = 6

type Chunk = { type: string; data: Buffer }

function chunks(png: Buffer): Chunk[] {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  const found: Chunk[] = []
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset)
    found.push({ type: png.toString('latin1', offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + length) })
    offset += 12 + length
  }
  return found
}

export function pngInfo(png: Buffer) {
  const header = chunks(png)[0].data
  const colourType = header[9]
  return {
    width: header.readUInt32BE(0),
    height: header.readUInt32BE(4),
    bitDepth: header[8],
    alpha: colourType === RGBA || colourType === 4,
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buffer: Buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

// Undoes the per-row filters of an 8-bit RGB image, then writes it back as unfiltered 8-bit RGBA with alpha 255.
export function addOpaqueAlpha(png: Buffer) {
  const all = chunks(png)
  const header = all[0].data
  const width = header.readUInt32BE(0)
  const height = header.readUInt32BE(4)
  if (header[8] !== 8 || header[9] !== RGB || header[12] !== 0) throw new Error('expected a non-interlaced 8-bit RGB PNG')
  const raw = zlib.inflateSync(Buffer.concat(all.filter((c) => c.type === 'IDAT').map((c) => c.data)))
  const stride = width * 3
  const previous = Buffer.alloc(stride)
  const row = Buffer.alloc(stride)
  const out = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const left = x >= 3 ? row[x - 3] : 0
      const up = previous[x]
      const upLeft = x >= 3 ? previous[x - 3] : 0
      const predictor =
        filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, upLeft) : 0
      row[x] = (line[x] + predictor) & 0xff
    }
    const target = y * (1 + width * 4)
    for (let x = 0; x < width; x++) {
      out[target + 1 + x * 4] = row[x * 3]
      out[target + 2 + x * 4] = row[x * 3 + 1]
      out[target + 3 + x * 4] = row[x * 3 + 2]
      out[target + 4 + x * 4] = 255
    }
    row.copy(previous)
  }
  const ihdr = Buffer.from(header)
  ihdr[9] = RGBA
  const kept = all.filter((c) => !['IHDR', 'IDAT', 'IEND'].includes(c.type)).map((c) => chunk(c.type, c.data))
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    ...kept,
    chunk('IDAT', zlib.deflateSync(out, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
