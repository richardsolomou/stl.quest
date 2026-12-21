import { describe, expect, it } from 'vitest'
import type { QuotingPreset } from './quotingPresets'
import type { PresetEstimateReport } from './slicerEstimates'
import {
  guestClaimId,
  guestEstimateFormat,
  isGuestClaimId,
  nextGuestEstimateClaim,
  publicQuoteEstimate,
  publicQuoteGate,
  SLICER_QUOTE_WAIT_MS,
  storedSlicerQuoteSettings,
  type GuestEstimate,
} from './slicerQuotes'

const profiles = { machine: '{}', process: '{}', filament: '{}' }
const anyPrinter: QuotingPreset = { id: 'any', name: 'Any PLA', engine: 'orcaslicer', profiles, digest: 'd1' }
const boundPrinter: QuotingPreset = { id: 'mk4', name: 'MK4 PLA', printerId: 'mk4', engine: 'orcaslicer', profiles, digest: 'd2' }
const presets = [boundPrinter, anyPrinter]

const spread = (median: number) => ({ median, p90: median * 3 })
/** A report of `prints` sliced prints, of which geometry measured `measured`, with these median errors on both. */
function report(
  presetId: string,
  prints: number,
  slicer: { minutes?: number; material?: number },
  geometry: { minutes?: number; material?: number },
  measured = prints,
): PresetEstimateReport {
  const paired = (measure: 'minutes' | 'material') =>
    slicer[measure] === undefined || geometry[measure] === undefined
      ? { prints: 0 }
      : { prints: measured, slicer: slicer[measure], geometry: geometry[measure] }
  return {
    paired: { minutes: paired('minutes'), material: paired('material') },
    presetId,
    estimated: prints,
    failed: {},
    accuracy: {
      slicer: {
        prints,
        ...(slicer.minutes !== undefined && { minutes: spread(slicer.minutes) }),
        ...(slicer.material !== undefined && { material: spread(slicer.material) }),
      },
      geometry: {
        prints,
        ...(geometry.minutes !== undefined && { minutes: spread(geometry.minutes) }),
        ...(geometry.material !== undefined && { material: spread(geometry.material) }),
      },
    },
  }
}

describe('storedSlicerQuoteSettings', () => {
  it('is off unless an admin turned it on', () => {
    expect(storedSlicerQuoteSettings(undefined)).toEqual({ enabled: false })
    expect(storedSlicerQuoteSettings({})).toEqual({ enabled: false })
    expect(storedSlicerQuoteSettings({ enabled: true })).toEqual({ enabled: true })
  })
})

describe('publicQuoteGate', () => {
  const better = { minutes: 0.05, material: 0.03 }
  const geometry = { minutes: 0.3, material: 0.12 }

  it('needs an active preset for any printer, since the form picks none', () => {
    expect(publicQuoteGate([boundPrinter], [report('mk4', 20, better, geometry)])).toEqual({ status: 'no_preset' })
    expect(publicQuoteGate([boundPrinter, { ...anyPrinter, archived: true }], [])).toEqual({ status: 'no_preset' })
  })

  it('waits for five verified prints, however close the first ones came', () => {
    expect(publicQuoteGate(presets, [])).toEqual({ status: 'few_prints', presetId: 'any', prints: 0 })
    expect(publicQuoteGate(presets, [report('any', 4, better, geometry)])).toEqual({
      status: 'few_prints',
      presetId: 'any',
      prints: 4,
    })
    // Another preset's prints never count for the public one.
    expect(publicQuoteGate(presets, [report('mk4', 50, better, geometry)])).toMatchObject({ status: 'few_prints', prints: 0 })
    expect(publicQuoteGate(presets, [report('any', 5, better, geometry)])).toEqual({
      status: 'ready',
      presetId: 'any',
    })
  })

  it('keeps geometry while the preset’s median time or filament error is larger than geometry’s on the same prints', () => {
    expect(publicQuoteGate(presets, [report('any', 8, { minutes: 0.4, material: 0.03 }, geometry)])).toEqual({
      status: 'less_accurate',
      presetId: 'any',
      measure: 'minutes',
    })
    expect(publicQuoteGate(presets, [report('any', 8, { minutes: 0.05, material: 0.2 }, geometry)])).toEqual({
      status: 'less_accurate',
      presetId: 'any',
      measure: 'material',
    })
    // A tie is no worse.
    expect(publicQuoteGate(presets, [report('any', 8, geometry, geometry)])).toMatchObject({ status: 'ready' })
  })

  it('reads the median alone, so one far-off print cannot hold the preset back or carry it', () => {
    const outlier = report('any', 8, better, geometry)
    outlier.accuracy.slicer.minutes = { median: 0.05, p90: 4 }
    expect(publicQuoteGate(presets, [outlier])).toMatchObject({ status: 'ready' })
  })

  it('compares the medians of the prints both estimates measured, not each estimate’s own', () => {
    // On all its prints the slicer lands closer than geometry, but on the prints geometry measured it lands further off.
    const subset = report('any', 8, better, geometry)
    subset.paired.minutes = { prints: 5, slicer: 0.4, geometry: 0.3 }
    expect(publicQuoteGate(presets, [subset])).toEqual({ status: 'less_accurate', presetId: 'any', measure: 'minutes' })
  })

  it('counts only prints both estimates measured, so a preset waits however far off it lands until geometry measured five', () => {
    const farOff = { minutes: 100, material: 100 }
    expect(publicQuoteGate(presets, [report('any', 8, farOff, {})])).toEqual({ status: 'few_prints', presetId: 'any', prints: 0 })
    expect(publicQuoteGate(presets, [report('any', 8, better, { minutes: 0.3 })])).toMatchObject({ status: 'few_prints', prints: 0 })
    expect(publicQuoteGate(presets, [report('any', 8, { minutes: 0.05 }, geometry)])).toMatchObject({ status: 'few_prints', prints: 0 })
    expect(publicQuoteGate(presets, [report('any', 8, farOff, geometry, 1)])).toEqual({ status: 'few_prints', presetId: 'any', prints: 1 })
    expect(publicQuoteGate(presets, [report('any', 8, better, geometry, 4)])).toMatchObject({ status: 'few_prints', prints: 4 })
    expect(publicQuoteGate(presets, [report('any', 8, better, geometry, 5)])).toMatchObject({ status: 'ready' })
  })

  it('waits on whichever measure geometry paired on fewer prints', () => {
    for (const measure of ['minutes', 'material'] as const) {
      const short = report('any', 8, better, geometry)
      short.paired[measure] = { ...short.paired[measure], prints: 4 }
      expect(publicQuoteGate(presets, [short])).toEqual({ status: 'few_prints', presetId: 'any', prints: 4 })
    }
  })
})

describe('guest claims', () => {
  it('tells a guest upload’s claim from a request’s by its ID', () => {
    const id = guestClaimId()
    expect(isGuestClaimId(id)).toBe(true)
    expect(isGuestClaimId(crypto.randomUUID())).toBe(false)
    expect(guestClaimId()).not.toBe(id)
  })

  it('slices STL and OBJ uploads as they came, and nothing that needs converting first', () => {
    expect(guestEstimateFormat('bracket.STL')).toBe('stl')
    expect(guestEstimateFormat('bracket.obj')).toBe('obj')
    expect(guestEstimateFormat('bracket.3mf')).toBeUndefined()
    expect(guestEstimateFormat('bracket.step')).toBeUndefined()
  })
})

const requestedAt = 1_000_000
function estimate(extra: Partial<GuestEstimate> = {}): GuestEstimate {
  return { uploadId: 'upload', presetId: 'any', presetDigest: 'd1', status: 'waiting', attempts: 0, requestedAt, ...extra }
}

describe('nextGuestEstimateClaim', () => {
  it('claims the longest-waiting upload first, with a lease that ends when the form stops waiting', () => {
    const later = estimate({ uploadId: 'later', requestedAt: requestedAt + 10 })
    const first = estimate({ uploadId: 'first' })
    expect(nextGuestEstimateClaim([later, first], presets, requestedAt + 20)).toEqual({
      uploadId: 'first',
      leaseExpiresAt: requestedAt + SLICER_QUOTE_WAIT_MS,
    })
  })

  it('claims nothing past the wait, already claimed or finished, or asked for with a preset that changed since', () => {
    const now = requestedAt + 1_000
    expect(nextGuestEstimateClaim([estimate()], presets, requestedAt + SLICER_QUOTE_WAIT_MS)).toBeUndefined()
    expect(nextGuestEstimateClaim([estimate({ status: 'claimed', leaseExpiresAt: now - 1 })], presets, now)).toBeUndefined()
    expect(nextGuestEstimateClaim([estimate({ status: 'done' }), estimate({ status: 'failed' })], presets, now)).toBeUndefined()
    expect(nextGuestEstimateClaim([estimate({ presetDigest: 'old' })], presets, now)).toBeUndefined()
    expect(nextGuestEstimateClaim([estimate()], [{ ...anyPrinter, archived: true }], now)).toBeUndefined()
  })
})

describe('publicQuoteEstimate', () => {
  const wait = { wait: true }
  const done = estimate({ status: 'done', seconds: 5_400, grams: 31.5 })

  it('quotes from geometry when no slicer estimate was asked for', () => {
    expect(publicQuoteEstimate(undefined, presets, requestedAt, wait)).toEqual({ source: 'geometry' })
  })

  it('prices from the worker’s figures once they landed, waiting or not', () => {
    expect(publicQuoteEstimate(done, presets, requestedAt + 5_000, wait)).toEqual({ source: 'slicer', minutes: 90, grams: 31.5 })
    expect(publicQuoteEstimate(done, presets, requestedAt + SLICER_QUOTE_WAIT_MS * 10, { wait: false })).toEqual({
      source: 'slicer',
      minutes: 90,
      grams: 31.5,
    })
  })

  it('waits while the worker may still answer within the minute the form waits', () => {
    expect(publicQuoteEstimate(estimate(), presets, requestedAt + 1_000, wait)).toEqual({ source: 'pending' })
    expect(publicQuoteEstimate(estimate(), presets, requestedAt + 59_999, wait)).toEqual({ source: 'pending' })
    expect(publicQuoteEstimate(estimate(), presets, requestedAt + 60_000, wait)).toEqual({ source: 'unavailable' })
    const slicing = estimate({ status: 'claimed', leaseExpiresAt: requestedAt + SLICER_QUOTE_WAIT_MS })
    expect(publicQuoteEstimate(slicing, presets, requestedAt + 30_000, wait)).toEqual({ source: 'pending' })
  })

  it('falls back, labelled, once the wait ran out, the worker failed, the caller cannot wait, or the preset changed', () => {
    const unavailable = { source: 'unavailable' }
    expect(publicQuoteEstimate(estimate(), presets, requestedAt + SLICER_QUOTE_WAIT_MS, wait)).toEqual(unavailable)
    const slicing = estimate({ status: 'claimed', leaseExpiresAt: requestedAt + SLICER_QUOTE_WAIT_MS })
    expect(publicQuoteEstimate(slicing, presets, requestedAt + SLICER_QUOTE_WAIT_MS, wait)).toEqual(unavailable)
    expect(publicQuoteEstimate(estimate({ status: 'failed', failureCode: 'timeout' }), presets, requestedAt + 1_000, wait)).toEqual(
      unavailable,
    )
    expect(publicQuoteEstimate(estimate(), presets, requestedAt + 1_000, { wait: false })).toEqual(unavailable)
    expect(publicQuoteEstimate({ ...done, presetDigest: 'old' }, presets, requestedAt + 1_000, wait)).toEqual(unavailable)
  })
})
