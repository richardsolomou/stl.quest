import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuotingPreset } from '../core/quotingPresets'
import { nextGuestEstimateClaim, SLICER_QUOTE_WAIT_MS } from '../core/slicerQuotes'
import { createDatabase } from '.'
import { DrizzleRepository } from './repository'
import { user } from './schema'

const profiles = { machine: '{}', process: '{}', filament: '{}' }
const preset: QuotingPreset = { id: 'pla', name: 'Any PLA', engine: 'orcaslicer', profiles, digest: 'd1' }
const now = 1_800_000_000_000
const measured = { dimensions: { widthMm: 10, depthMm: 10, heightMm: 10 }, volumeMm3: 1_000 }

describe('guest estimates', () => {
  let database: DrizzleRepository
  let repository: DrizzleRepository
  let other: DrizzleRepository

  async function workspace(name: string) {
    const created = await database.createWorkspace({ id: 'owner' }, name)
    const scoped = await database.scoped(created.id)
    await scoped.changeInventory('quotingPresets', () => [preset])
    return scoped
  }
  async function upload(scoped: DrizzleRepository, id: string, { expiresAt = now + 3_600_000 } = {}) {
    await scoped.reserveGuestUpload(
      { id, fileName: `${id}.stl`, client: id, bytes: 100, createdAt: now - 1_000, expiresAt },
      { uploads: 50, bytes: 100_000, perClient: 50 },
    )
    await scoped.measureGuestUpload(id, measured, now - 500, expiresAt)
  }
  const ask = async (scoped: DrizzleRepository, uploadId: string, requestedAt = now) =>
    await scoped.requestGuestEstimate({ uploadId, presetId: preset.id, presetDigest: preset.digest, requestedAt })
  const claim = async (scoped: DrizzleRepository, id: string, at = now + 1_000) =>
    await scoped.claimGuestEstimate((estimates, presets) => nextGuestEstimateClaim(estimates, presets, at), {
      id,
      claimedAt: at,
      requestedSince: at - SLICER_QUOTE_WAIT_MS,
    })
  const done = (completedAt: number) => ({ status: 'done' as const, seconds: 600, grams: 12, engineVersion: '2.5.4', completedAt })

  beforeEach(async () => {
    database = await DrizzleRepository.create(createDatabase(':memory:'))
    const created = new Date()
    await database.database
      .insert(user)
      .values({ id: 'owner', name: 'Owner', email: 'owner@example.com', emailVerified: true, createdAt: created, updatedAt: created })
      .run()
    repository = await workspace('Home')
    other = await workspace('Other')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await database.close()
  })

  it('asks once per held upload, and not for one that is gone or expired', async () => {
    await upload(repository, 'cube')
    await upload(repository, 'late', { expiresAt: now })

    expect(await ask(repository, 'cube')).toBe(true)
    expect(await ask(repository, 'cube', now + 5)).toBe(true)
    expect(await ask(repository, 'late')).toBe(false)
    expect(await ask(repository, 'missing')).toBe(false)
    expect(await repository.guestEstimate('cube')).toMatchObject({ status: 'waiting', attempts: 0, requestedAt: now })
    expect(await repository.guestEstimate('late')).toBeUndefined()
  })

  it('claims the longest-waiting upload, records the claim’s lease, and stores its result under the claim', async () => {
    await upload(repository, 'first')
    await upload(repository, 'second')
    await ask(repository, 'second', now + 10)
    await ask(repository, 'first')

    const claimed = await claim(repository, 'claim-1')

    expect(claimed).toEqual({
      estimate: expect.objectContaining({
        uploadId: 'first',
        status: 'claimed',
        claimId: 'claim-1',
        attempts: 1,
        leaseExpiresAt: now + SLICER_QUOTE_WAIT_MS,
      }),
      fileName: 'first.stl',
      preset,
    })
    expect(await repository.guestEstimateClaim('claim-1', now + 2_000)).toMatchObject({ fileName: 'first.stl', presets: [preset] })
    expect(await repository.finishGuestEstimate('claim-1', now + 2_000, () => done(now + 2_000))).toMatchObject({
      uploadId: 'first',
      status: 'done',
      seconds: 600,
      grams: 12,
    })
    expect((await claim(repository, 'claim-2'))?.estimate.uploadId).toBe('second')
    expect(await claim(repository, 'claim-3')).toBeUndefined()
  })

  it('claims nothing for an upload that expired, nor one asked for before the wait began', async () => {
    await upload(repository, 'expiring', { expiresAt: now + 1_000 })
    await ask(repository, 'expiring')
    await upload(repository, 'old')
    await ask(repository, 'old', now - SLICER_QUOTE_WAIT_MS)

    expect(await claim(repository, 'claim', now + 1_000)).toBeUndefined()
  })

  it('takes no workspace lock for a claim that finds nothing to do', async () => {
    const transaction = vi.spyOn(repository.database, 'transaction')

    expect(await claim(repository, 'claim')).toBeUndefined()
    expect(transaction).not.toHaveBeenCalled()
  })

  it('writes nothing when the finish refuses, and hands it nothing for a claim that does not exist', async () => {
    await upload(repository, 'cube')
    await ask(repository, 'cube')
    await claim(repository, 'claim')
    const refused = new Response(null, { status: 409 })

    await expect(
      repository.finishGuestEstimate('claim', now + 2_000, () => {
        throw refused
      }),
    ).rejects.toBe(refused)
    expect(await repository.guestEstimate('cube')).toMatchObject({ status: 'claimed' })
    const handed = vi.fn(() => done(now))
    expect(await repository.finishGuestEstimate('missing', now, handed)).toBeUndefined()
    expect(handed).toHaveBeenCalledWith(undefined, { presets: [] })
  })

  it('hands the finish no file name once the upload expired', async () => {
    await upload(repository, 'cube', { expiresAt: now + 3_000 })
    await ask(repository, 'cube')
    await claim(repository, 'claim')

    expect(await repository.guestEstimateClaim('claim', now + 3_000)).toEqual({
      estimate: expect.objectContaining({ uploadId: 'cube' }),
      presets: [preset],
    })
  })

  it('deletes an upload’s estimate with the upload, swept or removed', async () => {
    await upload(repository, 'removed')
    await upload(repository, 'swept', { expiresAt: now + 1_000 })
    await ask(repository, 'removed')
    await ask(repository, 'swept')

    await repository.removeGuestUpload('removed')
    await repository.expireGuestUploads(now + 1_000)

    expect(await repository.guestEstimate('removed')).toBeUndefined()
    expect(await repository.guestEstimate('swept')).toBeUndefined()
  })

  it('deletes a preset’s guest estimates with the preset', async () => {
    await upload(repository, 'cube')
    await ask(repository, 'cube')
    await repository.changeInventory('quotingPresets', () => [{ ...preset, archived: true }])

    await repository.deleteInventoryItem('quotingPresets', preset.id, () => undefined)

    expect(await repository.guestEstimate('cube')).toBeUndefined()
  })

  it('keeps each workspace’s guest estimates to itself', async () => {
    await upload(repository, 'cube')
    await ask(repository, 'cube')
    await claim(repository, 'claim')

    expect(await ask(other, 'cube')).toBe(false)
    expect(await other.guestEstimate('cube')).toBeUndefined()
    expect(await claim(other, 'other-claim')).toBeUndefined()
    expect(await other.guestEstimateClaim('claim', now + 2_000)).toBeUndefined()
    expect(await other.finishGuestEstimate('claim', now + 2_000, () => done(now))).toBeUndefined()
    expect(await repository.guestEstimate('cube')).toMatchObject({ status: 'claimed' })
  })
})
