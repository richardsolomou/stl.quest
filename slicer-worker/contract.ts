/**
 * The image's contract check: runs the worker, with the engine it carries, against a stand-in for STL Quest that hands
 * out fixture claims, and checks what the worker reports for each. CI runs it in the built image on every
 * architecture the image ships for: `docker run --rm --network none <image> node contract.ts`. Node runs this file
 * directly, so it uses only erasable TypeScript.
 */

import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { benchmark, box, obj, stl } from './fixtures.ts'
import { readConfig, run, type Claim } from './worker.ts'

const TOKEN = 'stlq_slicer_contract'

/** Profiles as an operator exports them from the engine: named for themselves, inheriting the engine's own presets. */
const a1 = {
  machine: { type: 'machine', name: 'Quote A1', from: 'User', inherits: 'Bambu Lab A1 0.4 nozzle' },
  process: { type: 'process', name: 'Quote 0.20', from: 'User', inherits: '0.20mm Standard @BBL A1' },
  filament: { type: 'filament', name: 'Quote PLA', from: 'User', inherits: 'Generic PLA @BBL A1' },
}

const marker = path.join(os.tmpdir(), `post-process-ran-${process.pid}`)

type Case = {
  id: string
  format: 'stl' | 'obj'
  model: Buffer
  profiles: Record<string, unknown>
  check: (body: Record<string, unknown>, outcome: string) => void
}

const within = (value: unknown, expected: number, tolerance: number) =>
  typeof value === 'number' && Math.abs(value - expected) <= expected * tolerance

const cases: Case[] = [
  {
    // The research measured 2,430 s and 24.89 g for this model with these presets.
    id: 'benchmark-stl',
    format: 'stl',
    model: stl(benchmark()),
    profiles: a1,
    check(body, outcome) {
      assert.equal(outcome, 'result', JSON.stringify(body))
      assert.ok(within(body.seconds, 2_430, 0.05), `seconds ${String(body.seconds)}`)
      assert.ok(within(body.grams, 24.89, 0.05), `grams ${String(body.grams)}`)
      assert.equal(body.engineVersion, process.env.ORCA_VERSION)
      assert.equal(body.presetDigest, 'digest-benchmark-stl')
    },
  },
  {
    id: 'benchmark-obj',
    format: 'obj',
    model: obj(benchmark(40, 200)),
    profiles: a1,
    check(body, outcome) {
      assert.equal(outcome, 'result', JSON.stringify(body))
      assert.ok(within(body.seconds, 2_430, 0.1), `seconds ${String(body.seconds)}`)
      assert.ok(within(body.grams, 24.89, 0.1), `grams ${String(body.grams)}`)
    },
  },
  {
    // A preset that would run a script and a plugin still estimates, without either.
    id: 'scripted-preset',
    format: 'stl',
    model: stl(box(20, 20, 10)),
    profiles: {
      ...a1,
      process: { ...a1.process, post_process: [`/bin/sh -c "touch ${marker}"`], slicing_pipeline_plugin: ['contract;0;slicing-pipeline'] },
    },
    check(body, outcome) {
      assert.equal(outcome, 'result', JSON.stringify(body))
      assert.ok(typeof body.seconds === 'number' && body.seconds > 0)
    },
  },
  {
    // Larger than the A1's 256 mm bed.
    id: 'oversized-model',
    format: 'stl',
    model: stl(box(400, 400, 10)),
    profiles: a1,
    check(body, outcome) {
      assert.equal(outcome, 'failure')
      assert.equal(body.code, 'unsupported_model', JSON.stringify(body))
    },
  },
  {
    id: 'unknown-parent',
    format: 'stl',
    model: stl(box(20, 20, 10)),
    profiles: { ...a1, filament: { ...a1.filament, inherits: 'No such filament' } },
    check(body, outcome) {
      assert.equal(outcome, 'failure')
      assert.equal(body.code, 'invalid_preset', JSON.stringify(body))
    },
  },
]

const queue = [...cases]
const reports = new Map<string, { outcome: string; body: Record<string, unknown> }>()
const stop = new AbortController()

const server = createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${TOKEN}`) return void response.writeHead(401).end()
  const url = new URL(request.url ?? '/', 'http://localhost')
  const job = /^\/api\/v1\/estimate-jobs\/([^/]+)\/(model|result|failure)$/.exec(url.pathname)
  if (request.method === 'POST' && url.pathname === '/api/v1/estimate-jobs') {
    const next = queue.shift()
    if (!next) return void response.writeHead(204).end()
    const claim: Claim = {
      id: next.id,
      attempt: 1,
      leaseExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      model: { format: next.format, url: `/api/v1/estimate-jobs/${next.id}/model` },
      preset: { id: `preset-${next.id}`, name: next.id, engine: 'orcaslicer', digest: `digest-${next.id}`, profiles: next.profiles },
    }
    return void response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify(claim))
  }
  const found = job && cases.find(({ id }) => id === job[1])
  if (!found) return void response.writeHead(404).end()
  if (job[2] === 'model') return void response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(found.model)
  let text = ''
  for await (const chunk of request) text += chunk
  reports.set(found.id, { outcome: job[2], body: JSON.parse(text) as Record<string, unknown> })
  response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  if (reports.size === cases.length) stop.abort()
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

const config = readConfig({
  ...process.env,
  STLQUEST_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  STLQUEST_TOKEN: TOKEN,
  POLL_SECONDS: '0.05',
  SLICE_TIMEOUT_SECONDS: '120',
})
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'contract-'))
const limit = setTimeout(() => stop.abort(), 10 * 60_000)
await run({ ...config, workDir: work }, stop.signal, { log: (line) => console.log(line) })
clearTimeout(limit)
server.close()

let failed = 0
for (const { id, check } of cases) {
  const report = reports.get(id)
  try {
    assert.ok(report, 'no report')
    check(report.body, report.outcome)
    console.log(`ok ${id}`)
  } catch (error) {
    failed += 1
    console.log(`not ok ${id}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
try {
  await fs.access(marker)
  failed += 1
  console.log('not ok the post-processing script ran')
} catch {
  console.log('ok no post-processing script ran')
}
assert.deepEqual(await fs.readdir(work), [], 'the worker left scratch files behind')
console.log('ok no scratch files left')
process.exit(failed ? 1 : 0)
