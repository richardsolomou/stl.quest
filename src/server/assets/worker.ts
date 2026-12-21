import { parentPort, workerData } from 'node:worker_threads'
import { errorMessage } from '../../core/error'
import { type MeshBudget, MeshDemandRefused } from '../../core/mesh/demand'
import { InvalidMeshError, MeshTooLargeError } from '../../core/mesh/stl'
import { readSlicedFile, SlicedFileError } from '../../core/slicedPlate'
import { generateVisualAssets, type VisualAssetWants } from './pipeline'
import { type PlateObject, writePlateObject } from './plateObject'

// worker_threads entry, bundled separately by `pnpm build` into
// .output/server/assets-worker.mjs. One job per worker: the buffer arrives
// transferred, results transfer back, and the process isolation means a
// pathological mesh cannot stall or crash request handling.
const job = workerData as
  | { mode: 'visual'; file: Uint8Array; wants: VisualAssetWants; budget?: MeshBudget }
  | { mode: 'plate'; file: Uint8Array; object: PlateObject; xmlPath: string; budget: MeshBudget }
  | { mode: 'sliced'; file: Uint8Array; stoppedAt?: number }

const fail = (error: unknown) => {
  parentPort!.postMessage({
    ok: false as const,
    message: errorMessage(error, String(error)),
    invalidMesh: error instanceof InvalidMeshError,
    meshTooLarge: error instanceof MeshTooLargeError,
    slicedFile: error instanceof SlicedFileError,
    ...(error instanceof MeshDemandRefused && {
      demand: { bytes: error.bytes, triangles: error.triangles, withoutPreview: error.withoutPreview },
    }),
  })
}

if (job.mode === 'sliced') {
  try {
    parentPort!.postMessage({
      ok: true as const,
      stage: 'complete' as const,
      plates: readSlicedFile(job.file, 'print.gcode.3mf', job.stoppedAt),
    })
  } catch (error) {
    fail(error)
  }
} else if (job.mode === 'plate') {
  try {
    parentPort!.postMessage({
      ok: true as const,
      stage: 'complete' as const,
      ...writePlateObject(job.file, job.object, job.xmlPath, job.budget),
    })
  } catch (error) {
    fail(error)
  }
} else {
  generateVisualAssets(
    job.file,
    job.wants,
    (thumbnailPng) => {
      parentPort!.postMessage({ ok: true as const, stage: 'thumbnail' as const, thumbnailPng }, [thumbnailPng.buffer as ArrayBuffer])
    },
    job.budget,
  ).then((generated) => {
    const transfers = [generated.previewStl?.buffer, generated.meshStl?.buffer].filter(
      (buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer,
    )
    parentPort!.postMessage({ ok: true as const, stage: 'complete' as const, ...generated }, transfers)
  }, fail)
}
