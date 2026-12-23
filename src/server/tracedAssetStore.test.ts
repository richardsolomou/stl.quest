import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { OptionalPostHogTelemetry, setActiveTelemetry } from './optionalTelemetry'
import { tracedAssetStore } from './tracedAssetStore'

let root: string
let store: LocalAssetStore
let telemetry: OptionalPostHogTelemetry

beforeEach(async () => {
  root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-traced-store-'))
  telemetry = new OptionalPostHogTelemetry(() => true)
  setActiveTelemetry(telemetry)
  store = tracedAssetStore(new LocalAssetStore(root), 'local')
  await store.initialize()
})
afterEach(async () => {
  setActiveTelemetry(undefined)
  vi.restoreAllMocks()
  await fs.promises.rm(root, { recursive: true, force: true })
})

it('stores and reads through the store it wraps', async () => {
  await store.write('models/ada-dragon.stl', new Uint8Array([1, 2, 3]))
  expect(await new Response((await store.read('models/ada-dragon.stl')).stream).bytes()).toEqual(new Uint8Array([1, 2, 3]))
})

it('stays an instance of its class', () => {
  expect(store).toBeInstanceOf(LocalAssetStore)
})

it('measures an operation by adapter and name, never its path', async () => {
  const [span, count] = [vi.spyOn(telemetry, 'span'), vi.spyOn(telemetry, 'count')]
  await store.write('models/ada-dragon.stl', new Uint8Array([1]))
  expect(count).toHaveBeenCalledWith('storage.operations', { adapter: 'local', operation: 'write', outcome: 'success' })
  expect(span).toHaveBeenCalledWith('storage.write', expect.any(Function), expect.objectContaining({ attributes: { adapter: 'local' } }))
  expect(JSON.stringify([span.mock.calls, count.mock.calls])).not.toContain('dragon')
})

it('counts a missing file apart from a failure and passes the error on', async () => {
  const count = vi.spyOn(telemetry, 'count')
  await expect(store.read('models/gone.stl')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(count).toHaveBeenCalledWith('storage.operations', { adapter: 'local', operation: 'read', outcome: 'missing' })
})
