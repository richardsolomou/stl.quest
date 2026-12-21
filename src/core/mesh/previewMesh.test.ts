import { describe, expect, it } from 'vitest'
import type { MeshDemand } from './demand'
import { decodePreviewMesh, encodePreviewMesh } from './previewMesh'

describe('preview mesh format', () => {
  it('round-trips indexed triangle positions within the quantization precision', async () => {
    const positions = new Float32Array([-20, 4, 3, 10, -8, 5, 2, 12, -6])
    const encoded = await encodePreviewMesh(positions, new Uint32Array([0, 1, 2, 0, 2, 1]))
    const decoded = (await decodePreviewMesh(encoded))!
    expect(encoded.subarray(0, 4)).toEqual(new TextEncoder().encode('PHM2'))
    expect(Array.from(decoded)).toEqual(
      [...positions, ...positions.subarray(0, 3), ...positions.subarray(6, 9), ...positions.subarray(3, 6)].map((value) =>
        expect.closeTo(value, 3),
      ),
    )
  })

  it('tells what decoding holds from its header, before it allocates', async () => {
    const encoded = await encodePreviewMesh(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]), new Uint32Array([0, 1, 2, 1, 3, 2]))
    const demands: MeshDemand[] = []
    expect((await decodePreviewMesh(encoded, (demand) => void demands.push(demand)))!.length).toBe(18)
    // The file in the decoder's heap, and the 8-byte vertices and 12-byte triangles out of it, twice, beside the triangle list.
    expect(demands).toEqual([{ triangles: 2, bytes: encoded.byteLength * 2 + (4 * 8 + 2 * 12) * 2 + 2 * 36 }])
  })

  it('compresses repeated indexed geometry', async () => {
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0])
    const indices = new Uint32Array(30_000).map((_, index) => index % 3)
    expect((await encodePreviewMesh(positions, indices)).byteLength).toBeLessThan(25_000)
  })

  it('keeps one vertex for each position, however many corners read it', async () => {
    // Corners 3 and 4 repeat the first two positions under other indices, as an unwelded mesh's corners do.
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 0, 10, 0, 0, 0, 0, 10])
    const encoded = await encodePreviewMesh(positions, new Uint32Array([0, 1, 2, 3, 4, 5]))
    expect(new DataView(encoded.buffer as ArrayBuffer).getUint32(8, true)).toBe(4)
    // The index encoding starts the second triangle at its last corner, as in the first test.
    expect(Array.from((await decodePreviewMesh(encoded))!)).toEqual(
      [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10, 0, 0].map((value) => expect.closeTo(value, 3)),
    )
  })

  it('keeps every corner when position lookups collide', async () => {
    // Whole-number corners along the three axes, so they quantize exactly, some repeat a position, two on one axis
    // differ in one coordinate only, and there are enough of them that lookups collide and probe further.
    const corners = 6000
    let seed = 1
    const next = () => ((seed = Math.imul(seed, 1_103_515_245) + 12_345) >>> 16) % 4096
    const positions = new Float32Array(corners * 3).map((_, index) => (index % 3 === Math.floor(index / 3) % 3 ? next() : 0))
    const identity = new Uint32Array(corners).map((_, index) => index)
    const encoded = await encodePreviewMesh(positions, identity)
    const key = (values: ArrayLike<number>, corner: number) => [0, 1, 2].map((axis) => Math.round(values[corner * 3 + axis])).join(',')
    const written = Array.from({ length: corners }, (_, corner) => key(positions, corner))
    expect(new DataView(encoded.buffer as ArrayBuffer).getUint32(8, true)).toBe(new Set(written).size)
    const decoded = (await decodePreviewMesh(encoded))!
    expect(Array.from({ length: corners }, (_, corner) => key(decoded, corner)).sort()).toEqual(written.sort())
  })

  it('rejects a vertex count larger than the indexed corners', async () => {
    const encoded = await encodePreviewMesh(new Float32Array(9), new Uint32Array([0, 1, 2]))
    new DataView(encoded.buffer as ArrayBuffer).setUint32(8, 4, true)
    await expect(decodePreviewMesh(encoded)).rejects.toThrow('preview exceeds the geometry budget')
  })

  it('ignores STL data', async () => {
    expect(await decodePreviewMesh(new Uint8Array(84))).toBeUndefined()
  })
})
