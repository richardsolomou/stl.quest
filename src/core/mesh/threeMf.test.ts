import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { denseThreeMf } from '../../../e2e/fixtures/denseMesh'
import { type MeshDemand, MeshDemandRefused } from './demand'
import { InvalidMeshError } from './stl'
import { modelXml, readThreeMfArchive, isModelPart, scanModelXml } from './threeMfArchive'
import { parseThreeMf } from './threeMf'

describe('parseThreeMf failures', () => {
  it('names the unzip stage and keeps the cause when the archive is not a zip', () => {
    let caught: unknown
    try {
      parseThreeMf(new Uint8Array([1, 2, 3, 4]))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(InvalidMeshError)
    expect((caught as InvalidMeshError).message).toBe('could not parse 3MF (unzip)')
    expect((caught as InvalidMeshError).cause).toBeInstanceOf(Error)
  })

  it('rejects a truncated ZIP directory', () => {
    const file = zipSync({ '3D/model.model': strToU8('<model/>') })
    expect(() => parseThreeMf(file.subarray(0, file.length - 22))).toThrow('could not parse 3MF (unzip)')
  })

  it('rejects document types before parsing a model', () => {
    const archive = zipSync({ '3D/model.model': strToU8('<!DOCTYPE model><model/>') })
    expect(() => parseThreeMf(archive)).toThrow('3MF document types are unsupported')
  })

  it('allows declaration text in comments and CDATA', () => {
    const xml = '<model><!-- <!DOCTYPE --><metadata><![CDATA[<!DOCTYPE]]></metadata></model>'
    expect(modelXml(strToU8(xml))).toBe(xml)
  })

  it('limits extracted model bytes independently of other archive members', () => {
    const archive = zipSync({ '3D/model.model': new Uint8Array(1024 * 1024 + 1) })
    expect(() => readThreeMfArchive(archive, isModelPart)).toThrow('3MF exceeds the extraction budget')
  })

  it('keeps a precise message for a well-formed archive that holds no model', () => {
    const archive = zipSync({ '[Content_Types].xml': strToU8('<Types/>') })
    expect(() => parseThreeMf(archive)).toThrow(new InvalidMeshError('3MF does not contain a model'))
  })
})

describe('3MF demand', () => {
  it('counts a part’s tags and its triangles, not the list that holds them', () => {
    const xml =
      '<model><mesh><triangles><triangle v1="0" v2="1" v3="2"/><triangle\tv1="0" v2="2" v3="1"></triangle></triangles></mesh></model>'
    expect(scanModelXml(strToU8(xml))).toEqual({ xml, tags: 9, triangles: 2 })
  })

  it('tells what the parse holds before inflating, before building the XML, and before writing what the build places', () => {
    // A 20 × 20 grid of 800 triangles, placed three times through components.
    const file = denseThreeMf(20, 3)
    const inflated = Object.values(readThreeMfArchive(file, isModelPart)).reduce((total, part) => total + part.byteLength, 0)
    const { tags } = scanModelXml(readThreeMfArchive(file, isModelPart)['3D/3dmodel.model'])
    const demands: MeshDemand[] = []
    const positions = parseThreeMf(file, (demand) => void demands.push(demand))

    expect(positions.length / 9).toBe(2400)
    expect(demands.map((demand) => demand.triangles)).toEqual([0, 800, 2400])
    const [inflating, parsing, writing] = demands
    // Before inflating, it surely holds the file and the text, two bytes a character beside the inflated bytes.
    expect(inflating.bytes).toBeGreaterThanOrEqual(file.byteLength + inflated * 3)
    // It guesses what its tags and the triangles among them will hold too, which only counting them tells.
    expect(inflating.likely!.bytes).toBeGreaterThan(inflating.bytes)
    expect(inflating.likely!.triangles).toBeGreaterThan(0)
    // Building the XML holds at least the 440 bytes a tag measured, beside what inflating held.
    expect(parsing.bytes).toBeGreaterThanOrEqual(inflating.bytes + tags * 440)
    // Writing holds the 36-byte triangles the build places, and the placed mesh's 441 vertices in double precision.
    expect(writing.bytes).toBeGreaterThanOrEqual(parsing.bytes + 2400 * 36 + 441 * 24)
    // Once it has counted them, it guesses writing places each triangle once, beside the vertices its other tags hold.
    expect(parsing.likely).toEqual({ triangles: 800, bytes: expect.any(Number) })
    expect(parsing.likely!.bytes).toBeGreaterThanOrEqual(parsing.bytes + 800 * 36 + 441 * 24)
  })

  it('guesses before inflating what writing a closed surface placed once holds, so a pass reserves for it once', () => {
    const file = denseThreeMf(100)
    const demands: MeshDemand[] = []
    parseThreeMf(file, (demand) => void demands.push(demand))

    const [inflating, , writing] = demands
    expect(inflating.likely!.triangles).toBeGreaterThanOrEqual(writing.triangles)
    expect(inflating.likely!.bytes).toBeGreaterThanOrEqual(writing.bytes)
  })

  it.each([0, 1, 2])('lets a refusal at demand %i through, rather than calling the file invalid', (refusedAt) => {
    const refused = new MeshDemandRefused(1, 0, 1)
    let demand = 0
    expect(() =>
      parseThreeMf(denseThreeMf(4, 2), () => {
        if (demand++ === refusedAt) throw refused
      }),
    ).toThrow(refused)
  })

  it('inflates no more than the directory declared for a caller that learns it, and as before for one that does not', () => {
    const file = zipSync({ '3D/model.model': strToU8('<model/>'.repeat(64)) })
    const directory = new DataView(file.buffer, file.byteOffset).getUint32(file.length - 6, true)
    // The directory's record of the model's inflated size, under what its member holds.
    new DataView(file.buffer, file.byteOffset).setUint32(directory + 24, 8, true)
    const declared: number[] = []
    expect(() => readThreeMfArchive(file, isModelPart, (bytes) => void declared.push(bytes))).toThrow('3MF exceeds the extraction budget')
    expect(declared).toEqual([8])
    expect(Object.keys(readThreeMfArchive(file, isModelPart))).toEqual(['3D/model.model'])
  })
})
