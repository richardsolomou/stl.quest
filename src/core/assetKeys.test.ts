import { describe, expect, it } from 'vitest'
import { assetContentType, createAssetKey, MODEL_FILE_TYPES, MODEL_FORMATS, modelFormat, previewKey, thumbnailKey } from './assetKeys'

describe('preview asset keys', () => {
  it('uses the current quantized preview extension', () => {
    expect(previewKey('todo/model.stl')).toBe('previews/model.phm')
  })

  it('preserves 3MF model files and uses format-independent generated keys', () => {
    const key = createAssetKey('00000000-0000-4000-8000-000000000001', 'Assembly.3MF')
    expect(key).toBe('models/00000000-0000-4000-8000-000000000001__Assembly.3mf')
    expect(assetContentType(key)).toBe('application/vnd.ms-package.3dmanufacturing-3dmodel+xml')
    expect(previewKey(key)).toBe('previews/00000000-0000-4000-8000-000000000001__Assembly.phm')
    expect(thumbnailKey(key, 'image/png')).toBe('thumbnails/00000000-0000-4000-8000-000000000001__Assembly.png')
  })

  it('preserves OBJ model files and uses format-independent generated keys', () => {
    const key = createAssetKey('00000000-0000-4000-8000-000000000001', 'Assembly.OBJ')
    expect(key).toBe('models/00000000-0000-4000-8000-000000000001__Assembly.obj')
    expect(assetContentType(key)).toBe('model/obj')
    expect(previewKey(key)).toBe('previews/00000000-0000-4000-8000-000000000001__Assembly.phm')
    expect(thumbnailKey(key, 'image/png')).toBe('thumbnails/00000000-0000-4000-8000-000000000001__Assembly.png')
  })
})

describe('modelFormat', () => {
  it.each([
    ['Bracket.STL', 'stl'],
    ['Assembly.3mf', '3mf'],
    ['Figure.Obj', 'obj'],
  ])('reads %s as %s', (fileName, format) => {
    expect(modelFormat(fileName)).toBe(format)
  })

  it('has no format for an unsupported file', () => {
    expect(modelFormat('notes.txt')).toBeUndefined()
  })
})

describe('model file types', () => {
  it('lets pickers and drop zones accept every model format, and nothing else', () => {
    expect(new Set(Object.values(MODEL_FILE_TYPES).flat())).toEqual(new Set(MODEL_FORMATS.map((format) => `.${format}`)))
  })
})
