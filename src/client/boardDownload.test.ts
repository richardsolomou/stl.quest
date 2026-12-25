// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeUserAgent, type NativeCapability } from '../contracts/nativeBridge'
import {
  startDownload,
  requestCoverHref,
  requestDownloadHref,
  requestMeshDownloadHref,
  requestModelHref,
  requestThumbnailHref,
} from './boardDownload'

const print = (id: string, updatedAt = 1700) => ({ id, updatedAt })

describe('requestDownloadHref', () => {
  it('downloads a single request directly', () => {
    expect(requestDownloadHref([print('abc')])).toBe('/api/files/abc?v=1700')
  })

  it('downloads several requests as a batch archive', () => {
    expect(requestDownloadHref(['a', 'b', 'c'].map((id) => print(id)))).toBe('/api/files/batch?id=a&id=b&id=c')
  })

  it('encodes ids in the batch query', () => {
    expect(requestDownloadHref(['a b', 'c&d'].map((id) => print(id)))).toBe('/api/files/batch?id=a+b&id=c%26d')
  })
})

// Both routes answer with a year of immutable caching, so a replaced model has to arrive under a new URL.
describe('stored asset urls', () => {
  it.each([
    ['the full mesh', () => requestModelHref(print('abc'), false), '/api/files/abc?inline=1&mesh=1&v=1700'],
    ['its preview mesh', () => requestModelHref(print('abc'), true), '/api/files/abc?inline=1&preview=1&v=1700'],
    ['the STL tessellated from a CAD model', () => requestMeshDownloadHref(print('abc')), '/api/files/abc?mesh=1&v=1700'],
    ['its thumbnail', () => requestThumbnailHref(print('abc')), '/api/thumbs/abc?v=1700'],
    ['its source cover', () => requestCoverHref(print('abc')), '/api/source-images/abc?v=1700'],
  ])('versions %s by the print last change', (_name, build, expected) => {
    expect(build()).toBe(expected)
  })

  it('asks for a thumbnail again under a new url', () => {
    expect(requestThumbnailHref(print('abc'), 2)).toBe('/api/thumbs/abc?retry=2&v=1700')
  })

  it('moves every url when the stored model is replaced', () => {
    expect(requestThumbnailHref(print('abc', 1800))).not.toBe(requestThumbnailHref(print('abc', 1700)))
    expect(requestModelHref(print('abc', 1800), false)).not.toBe(requestModelHref(print('abc', 1700), false))
  })
})

describe('starting a download', () => {
  const browserAgent = navigator.userAgent

  /** Starts a download, in a shell with `capabilities` or in a browser, and says who was asked for the file. */
  function start(capabilities?: NativeCapability[]) {
    const posted: unknown[] = []
    const opened: string[] = []
    if (capabilities) {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities })}`,
      )
      window.ReactNativeWebView = { postMessage: (sent) => posted.push(JSON.parse(sent)) }
    }
    const click = (event: Event) => {
      event.preventDefault()
      opened.push((event.target as HTMLAnchorElement).href)
    }
    document.addEventListener('click', click)
    startDownload('/api/files/abc?v=1700')
    document.removeEventListener('click', click)
    return { posted, opened, left: document.querySelectorAll('a').length }
  }
  const FILE = new URL('/api/files/abc?v=1700', window.location.href).href

  afterEach(() => {
    vi.restoreAllMocks()
    delete window.ReactNativeWebView
  })

  it('asks a shell that downloads files itself, and opens nothing', () => {
    expect(start(['push', 'download'])).toEqual({ posted: [{ type: 'download', url: FILE }], opened: [], left: 0 })
  })

  it.each([
    ['an ordinary browser', undefined],
    ['a shell from before downloads', ['push'] as NativeCapability[]],
  ])('clicks a download link in %s', (_, capabilities) => {
    expect(start(capabilities)).toEqual({ posted: [], opened: [FILE], left: 0 })
  })
})
