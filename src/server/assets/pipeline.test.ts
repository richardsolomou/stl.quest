import { describe, expect, it } from 'vitest'
import { generateVisualAssets } from './pipeline'
import { MeshDemandRefused } from '../../core/mesh/demand'
import { decodePreviewMesh } from '../../core/mesh/previewMesh'
import { ASSET_GENERATION_MEMORY_BUDGET, assetGenerationReservation, meshPassBytes, PREVIEW_ENCODING_BYTES } from '../../core/uploadLimits'
import { denseThreeMf, gridObj, previewFormatMesh } from '../../../e2e/fixtures/denseMesh'
import { exportBinaryStl, InvalidMeshError, parseStl } from '../../core/mesh/stl'
import { zipSync, strToU8 } from 'fflate'
import fs from 'node:fs'

// Written with Open CASCADE: a 20 mm cube with an 8 mm through hole (the same cube again in a file whose unit is the
// metre), and an assembly of a 40 × 40 × 5 mm plate with one 8 × 10 mm peg part placed twice on top.
const stepFixture = (name: string) => new Uint8Array(fs.readFileSync(new URL(`../../../e2e/fixtures/step/${name}`, import.meta.url)))
const HOLED_CUBE_MM3 = 20 ** 3 - Math.PI * 4 ** 2 * 20
const ASSEMBLY_MM3 = 40 * 40 * 5 + 2 * Math.PI * 4 ** 2 * 10

function meshVolume(positions: Float32Array) {
  let six = 0
  for (let index = 0; index < positions.length; index += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(index, index + 9)
    six += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  }
  return Math.abs(six) / 6
}

const roundedDimensions = ({ widthMm, depthMm, heightMm }: { widthMm: number; depthMm: number; heightMm: number }) => ({
  widthMm: Math.round(widthMm * 1000) / 1000,
  depthMm: Math.round(depthMm * 1000) / 1000,
  heightMm: Math.round(heightMm * 1000) / 1000,
})

function sphereStl(rings: number, segments: number, radius = 20): Uint8Array {
  const verts: number[] = []
  const point = (ring: number, segment: number) => {
    const phi = (ring / rings) * Math.PI
    const theta = (segment / segments) * 2 * Math.PI
    return [radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi)]
  }
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a = point(ring, segment)
      const b = point(ring + 1, segment)
      const c = point(ring + 1, segment + 1)
      const d = point(ring, segment + 1)
      verts.push(...a, ...b, ...c, ...a, ...c, ...d)
    }
  }
  const positions = new Float32Array(verts)
  const indices = new Uint32Array(positions.length / 3)
  for (let index = 0; index < indices.length; index++) indices[index] = index
  return exportBinaryStl(positions, indices)
}

/** The sphere's triangles, each shrunk toward its centre, so no two corners share a position, even once quantized. */
function sphereSoupStl(rings: number, segments: number): Uint8Array {
  const stl = sphereStl(rings, segments)
  const positions = parseStl(stl)
  for (let index = 0; index < positions.length; index += 9) {
    for (let axis = 0; axis < 3; axis++) {
      const centre = (positions[index + axis] + positions[index + 3 + axis] + positions[index + 6 + axis]) / 3
      for (let corner = 0; corner < 9; corner += 3) positions[index + corner + axis] += (centre - positions[index + corner + axis]) * 0.3
    }
  }
  return exportBinaryStl(positions)
}

describe('server asset pipeline', () => {
  it('parses OBJ meshes and renders their thumbnail', async () => {
    const file = new TextEncoder().encode('o plate\nv 0 0 0\nv 10 0 0\nv 10 20 0\nv 0 20 0\nf 1 2 3 4\n')
    let thumbnail: Uint8Array | undefined
    const generated = await generateVisualAssets(file, { thumbnail: true, preview: false, tessellate: false }, (value) => {
      thumbnail = value
    })
    expect(generated.modelDimensions).toEqual({ widthMm: 10, depthMm: 20, heightMm: 0 })
    expect(thumbnail?.subarray(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  })
  it('parses a 3MF build with object transforms and renders its thumbnail', async () => {
    const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources><object id="1" type="model"><mesh>
    <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="2" z="0"/></vertices>
    <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
  </mesh></object><object id="2" type="model"><components>
    <component objectid="1" transform="1 0 0 0 1 0 0 0 1 2 0 0"/>
  </components></object></resources>
  <build><item objectid="1"/><item objectid="2"/></build>
</model>`
    const file = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), '3D/3dmodel.model': strToU8(model) })
    let thumbnail: Uint8Array | undefined
    const generated = await generateVisualAssets(file, { thumbnail: true, preview: false, tessellate: false }, (value) => {
      thumbnail = value
    })
    expect(generated.modelDimensions).toEqual({ widthMm: 30, depthMm: 20, heightMm: 0 })
    expect(thumbnail?.subarray(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  })

  it('resolves production-extension components stored in separate model parts', async () => {
    const main = `<?xml version="1.0"?><model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
<resources><object id="2" type="model"><components><component p:path="/3D/Objects/part.model" objectid="1"/></components></object></resources>
<build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></build></model>`
    const part = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="20" z="0"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>`
    const file = zipSync({ '3D/3dmodel.model': strToU8(main), '3D/Objects/part.model': strToU8(part) })
    const generated = await generateVisualAssets(file, { thumbnail: false, preview: false, tessellate: false })
    expect(generated.modelDimensions).toEqual({ widthMm: 10, depthMm: 20, heightMm: 0 })
  })

  it('parses binary STL and renders a non-empty transparent-background thumbnail', async () => {
    let thumbnailPng: Uint8Array | undefined
    const generated = await generateVisualAssets(sphereStl(24, 32), { thumbnail: true, preview: false, tessellate: false }, (thumbnail) => {
      thumbnailPng = thumbnail
    })
    expect(thumbnailPng!.subarray(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    expect(thumbnailPng!.length).toBeGreaterThan(1000)
    expect(generated.modelVolumeMm3).toBeGreaterThan(32_000)
    expect(generated.modelVolumeMm3).toBeLessThan(34_000)
    expect(generated.modelSurfaceAreaMm2).toBeCloseTo(4 * Math.PI * 20 ** 2, -2)
  })

  it('ignores binary STL facet colors when rendering thumbnails', async () => {
    const plain = sphereStl(8, 12)
    const colored = plain.slice()
    for (let offset = 84 + 48; offset < colored.length; offset += 50) {
      colored[offset] = 0xff
      colored[offset + 1] = 0xff
    }

    const render = async (file: Uint8Array) => {
      let thumbnail: Uint8Array | undefined
      await generateVisualAssets(file, { thumbnail: true, preview: false, tessellate: false }, (generated) => {
        thumbnail = generated
      })
      return thumbnail
    }

    expect(await render(colored)).toEqual(await render(plain))
  })

  it('parses ascii STL', () => {
    const ascii = new TextEncoder().encode(`solid probe
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 10 0 0
    vertex 0 10 0
  endloop
endfacet
endsolid probe`)
    const positions = parseStl(ascii)
    expect(positions.length).toBe(9)
  })

  it('rejects garbage input with a controlled error', () => {
    expect(() => parseStl(new TextEncoder().encode('not an stl at all'))).toThrow(InvalidMeshError)
  })

  it('rejects truncated binary STL with a controlled error', () => {
    const whole = sphereStl(8, 12)
    // Keep the 84-byte header (declaring the full triangle count) but drop the trailing
    // face data, so the header promises more bytes than the buffer holds.
    const truncated = whole.slice(0, whole.length - 200)
    expect(() => parseStl(truncated)).toThrow(InvalidMeshError)
    expect(() => parseStl(truncated)).not.toThrow('Offset is outside the bounds')
  })

  it('skips previews for small meshes and decimates heavy ones under the byte cap', async () => {
    const small = await generateVisualAssets(sphereStl(24, 32), { thumbnail: false, preview: true, tessellate: false })
    expect(small.previewStl).toBeUndefined()

    const heavy = sphereStl(420, 500) // 420k triangles ≈ 21 MB, over both thresholds
    const { previewStl } = await generateVisualAssets(heavy, { thumbnail: false, preview: true, tessellate: false })
    expect(previewStl).toBeDefined()
    expect(previewStl!.length).toBeLessThanOrEqual(Math.min(5_000_000, heavy.length * 0.45))
    const previewPositions = (await decodePreviewMesh(previewStl!))!
    expect(previewPositions.length).toBeGreaterThan(0)
    expect(previewPositions.length / 9).toBe(new DataView(heavy.buffer, heavy.byteOffset, heavy.byteLength).getUint32(80, true))
  }, 60_000)

  // Over the preview's triangle cap, so each is simplified: a closed surface welded, and one whose triangles share no
  // corners in parts. Each part is a band of the sphere's rings, so a part read from the wrong place leaves a pole out.
  it.each([
    ['a closed surface, welded', sphereStl],
    ['a mesh whose triangles share no corners, in parts', sphereSoupStl],
  ])(
    'simplifies %s under the byte cap, keeping the whole model',
    async (_, mesh) => {
      const file = mesh(640, 800)
      const { previewStl } = await generateVisualAssets(file, { thumbnail: false, preview: true, tessellate: false })
      expect(previewStl).toBeDefined()
      expect(previewStl!.length).toBeLessThanOrEqual(Math.min(5_000_000, file.length * 0.45))
      const previewPositions = (await decodePreviewMesh(previewStl!))!
      expect(previewPositions.length / 9).toBeGreaterThan(0)
      expect(previewPositions.length / 9).toBeLessThan(640 * 800 * 2)
      const heights = previewPositions.filter((_height, index) => index % 3 === 2)
      expect(heights.reduce((lowest, height) => Math.min(lowest, height))).toBeLessThan(-19)
      expect(heights.reduce((highest, height) => Math.max(highest, height))).toBeGreaterThan(19)
    },
    60_000,
  )

  describe('a mesh denser than its reservation covers', () => {
    // Each pass reserves what its file's size covers, then what each refusal says, until one goes through.
    async function reservedUntilDone(file: Uint8Array, name: string, preview: boolean) {
      const thumbnails: Uint8Array[] = []
      const refusals: MeshDemandRefused[] = []
      let reserved = assetGenerationReservation(name, file.byteLength, preview)
      for (;;) {
        try {
          const generated = await generateVisualAssets(
            file.slice(),
            { thumbnail: true, preview, tessellate: false },
            (thumbnail) => void thumbnails.push(thumbnail),
            { reserved, limit: ASSET_GENERATION_MEMORY_BUDGET },
          )
          return { generated, reserved, refusals, thumbnails }
        } catch (error) {
          if (!(error instanceof MeshDemandRefused)) throw error
          // A refusal comes before the pass draws its thumbnail, and asks for more than it held.
          expect(thumbnails).toHaveLength(0)
          expect(error.bytes).toBeGreaterThan(reserved)
          // It says what the pass needs without its preview too, which is all of it for a pass that makes none.
          if (preview) expect(error.withoutPreview).toBeLessThanOrEqual(error.bytes)
          else expect(error.withoutPreview).toBe(error.bytes)
          refusals.push(error)
          reserved = error.bytes
        }
      }
    }

    it.each([
      ['a 3MF placing its grid many times', 'dense.3mf', () => denseThreeMf(40, 160), 3200 * 160, [true, false]],
      ['an OBJ of quads', 'grid.obj', () => gridObj(460), 460 * 460 * 2, [true, false]],
      ['a .stl holding the preview format', 'model.stl', () => previewFormatMesh(460), 460 * 460 * 2, [true, false]],
    ])(
      'stops %s before it holds more than it reserved, and goes through holding what its triangles need',
      async (_, name, make, triangles, previews) => {
        for (const preview of previews) {
          const file = await make()
          const { generated, reserved, refusals, thumbnails } = await reservedUntilDone(file, name, preview)
          expect(refusals.length, `${name} preview ${preview}`).toBeGreaterThan(0)
          expect(refusals.at(-1)!.triangles).toBe(triangles)
          expect(generated.meshMemory?.triangles).toBe(triangles)
          expect(reserved).toBeGreaterThanOrEqual(meshPassBytes(file.byteLength, { triangles, bytes: 0 }, { thumbnail: true, preview }))
          expect(Boolean(generated.previewStl)).toBe(preview)
          expect(thumbnails).toHaveLength(1)
        }
      },
      60_000,
    )

    it('reserves a preview’s encoding for a .stl holding the preview format, whose name says it gets none', async () => {
      const file = await previewFormatMesh(460)
      expect(assetGenerationReservation('model.stl', file.byteLength)).toBeLessThan(PREVIEW_ENCODING_BYTES)
      const { reserved } = await reservedUntilDone(file, 'model.stl', true)
      expect(reserved).toBeGreaterThan(PREVIEW_ENCODING_BYTES)
    }, 60_000)
  })

  it('leaves a mesh pass’s peak unknown on the main thread, which it shares with requests and other passes', async () => {
    const { meshMemory } = await generateVisualAssets(sphereStl(24, 32), { thumbnail: true, preview: false, tessellate: false })
    expect(meshMemory).toStrictEqual({ triangles: 24 * 32 * 2, peakBytes: undefined })
  })

  describe('STEP models', () => {
    it('tessellates a STEP part into a thumbnail, a mesh STL, and a volume within 1 % of the solid', async () => {
      let thumbnail: Uint8Array | undefined
      const generated = await generateVisualAssets(
        stepFixture('cube-with-hole.step'),
        { thumbnail: true, preview: true, tessellate: true },
        (value) => {
          thumbnail = value
        },
      )
      expect(roundedDimensions(generated.modelDimensions)).toEqual({ widthMm: 20, depthMm: 20, heightMm: 20 })
      expect(Math.abs(generated.modelVolumeMm3! / HOLED_CUBE_MM3 - 1)).toBeLessThan(0.01)
      expect(thumbnail?.subarray(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
      expect(Math.abs(meshVolume(parseStl(generated.meshStl!)) / HOLED_CUBE_MM3 - 1)).toBeLessThan(0.01)
      // A light mesh needs no separate preview: the viewer opens the mesh itself.
      expect(generated.previewStl).toBeUndefined()
    })

    it('reads a STEP file in its own unit and measures it in millimetres', async () => {
      const generated = await generateVisualAssets(stepFixture('cube-with-hole-metres.step'), {
        thumbnail: false,
        preview: false,
        tessellate: true,
      })
      expect(roundedDimensions(generated.modelDimensions)).toEqual({ widthMm: 20, depthMm: 20, heightMm: 20 })
      expect(Math.abs(generated.modelVolumeMm3! / HOLED_CUBE_MM3 - 1)).toBeLessThan(0.01)
    })

    it('joins every body of a STEP assembly into one mesh', async () => {
      const generated = await generateVisualAssets(stepFixture('assembly.step'), { thumbnail: false, preview: false, tessellate: true })
      expect(roundedDimensions(generated.modelDimensions)).toEqual({ widthMm: 40, depthMm: 40, heightMm: 15 })
      expect(Math.abs(generated.modelVolumeMm3! / ASSEMBLY_MM3 - 1)).toBeLessThan(0.01)
      expect(Math.abs(meshVolume(parseStl(generated.meshStl!)) / ASSEMBLY_MM3 - 1)).toBeLessThan(0.01)
    })

    it('rejects a corrupt STEP file with a controlled error', async () => {
      const truncated = stepFixture('cube-with-hole.step').slice(0, 9000)
      await expect(generateVisualAssets(truncated, { thumbnail: true, preview: true, tessellate: true })).rejects.toThrow(InvalidMeshError)
    })

    it('rejects a STEP file that holds no shapes', async () => {
      const empty = new TextEncoder().encode(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n",
      )
      await expect(generateVisualAssets(empty, { thumbnail: false, preview: false, tessellate: true })).rejects.toThrow(InvalidMeshError)
    })

    it('goes by the extension, so a file whose content does not match it fails instead of skipping its mesh', async () => {
      // A mesh named .step would otherwise be read as a mesh and leave the request waiting for an STL forever.
      await expect(generateVisualAssets(sphereStl(12, 8), { thumbnail: false, preview: false, tessellate: true })).rejects.toThrow(
        InvalidMeshError,
      )
      // A STEP file named .stl would otherwise have its STEP text served to the viewer and slicers as its mesh.
      await expect(
        generateVisualAssets(stepFixture('cube-with-hole.step'), { thumbnail: false, preview: false, tessellate: false }),
      ).rejects.toThrow(InvalidMeshError)
    })
  })
})
