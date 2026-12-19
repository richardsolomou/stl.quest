// Runs the bundled asset worker on its own, the way the server does, and checks that it tessellates a
// STEP model: `node scripts/checkAssetWorker.mjs [worker] < model.step`. Plain JavaScript with no
// imports from the repository, so the container smoke test can pipe it into an image that holds only
// `.output`. Prints the model's size, the mesh's triangle count, the time taken and peak memory.
import { Worker } from 'node:worker_threads'
import path from 'node:path'

const workerPath = path.resolve(process.argv[2] ?? '.output/server/assets-worker.mjs')
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const file = new Uint8Array(Buffer.concat(chunks))
if (!file.byteLength) throw new Error('pipe a STEP file into stdin')

const started = performance.now()
const result = await new Promise((resolve, reject) => {
  const worker = new Worker(workerPath, {
    workerData: { mode: 'visual', file, wants: { thumbnail: true, preview: false, tessellate: true } },
    // Not this script's flags: the smoke test runs it through `node --input-type=module -e`.
    execArgv: [],
    transferList: [file.buffer],
  })
  let thumbnail = false
  worker.on('message', (message) => {
    if (!message.ok) reject(new Error(`the worker failed: ${message.message}`))
    else if (message.stage === 'thumbnail') thumbnail = true
    else resolve({ ...message, thumbnail })
  })
  worker.once('error', reject)
  worker.once('exit', (code) => reject(new Error(`the worker exited with ${code} before it finished`)))
})

const triangles = result.meshStl ? new DataView(result.meshStl.buffer, result.meshStl.byteOffset).getUint32(80, true) : 0
if (!result.modelDimensions || !triangles || !result.thumbnail) {
  throw new Error(`the worker did not tessellate the model: ${JSON.stringify({ ...result, meshStl: undefined })}`)
}
console.log(
  JSON.stringify({
    dimensionsMm: result.modelDimensions,
    volumeMm3: Math.round(result.modelVolumeMm3 ?? 0),
    triangles,
    seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
    maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
  }),
)
process.exit(0)
