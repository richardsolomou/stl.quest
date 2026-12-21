import { getHeapStatistics, setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { isMainThread } from 'node:worker_threads'
import { errorMessage } from '../../core/error'
import { STEP_TESSELLATION, stepPositions } from '../../core/mesh/step'
import { InvalidMeshError, MeshTooLargeError } from '../../core/mesh/stl'

/** What a STEP conversion held, for the queue to log against its reservation. */
export type TessellationMemory = {
  triangles: number
  /** The tessellator's WebAssembly heap, which only grows, so its size once it returned is its peak. */
  converterHeapBytes: number
  /** The JavaScript heap in use with the mesh arrays the tessellator returned, which the worker's heap limit bounds. */
  jsHeapBytes: number
  /**
   * The most the conversion was seen holding, its JavaScript heap and every buffer outside it together, sampled after
   * each large allocation through the outputs built from the mesh. In a worker, only its own; in-process, the server's.
   */
  peakBytes: number
}

/** The JavaScript heap and the buffers outside it, the WebAssembly heaps included, that this thread holds now. */
export function heldBytes() {
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

let collectGarbage: (() => void) | null | undefined

/**
 * What this worker holds once its garbage is collected, so a pass measured from it counts only what it holds: garbage
 * left from before a pass and collected during it would otherwise come off the pass's peak, down to nothing. Undefined
 * when this runtime cannot collect on demand. Only a pass in its own worker calls it: a collection blocks its thread.
 */
export function liveBytes() {
  if (collectGarbage === undefined) {
    try {
      // `gc` is only defined in a context made after this flag is set; it collects the whole thread's heap.
      setFlagsFromString('--expose-gc')
      collectGarbage = runInNewContext('gc') as () => void
    } catch {
      collectGarbage = null
    }
  }
  if (!collectGarbage) return undefined
  collectGarbage()
  return heldBytes()
}

/**
 * The most a mesh file's pass in its own worker is seen holding, over what the worker held live before it, its file
 * included, as `sample` reads it after each large allocation. Unknown on the main thread, where a pass shares the heap
 * with requests and other passes, so no reading is its own, and a collection there would stall every request.
 */
export function passPeak(fileBytes: number) {
  const live = isMainThread ? undefined : liveBytes()
  let peakBytes = 0
  return {
    sample: () => void (peakBytes = Math.max(peakBytes, heldBytes())),
    bytes: () => (live === undefined ? undefined : peakBytes - live + fileBytes),
  }
}

/** Raises a pass's peak to what its thread holds now, after an allocation that may have made a new one. */
export function sampleTessellationPeak(memory: Pick<TessellationMemory, 'peakBytes'>) {
  memory.peakBytes = Math.max(memory.peakBytes, heldBytes())
}

/** Tessellates a STEP file with Open CASCADE into one triangle list in millimetres, every assembly body included. */
export async function tessellateStep(file: Uint8Array): Promise<{ positions: Float32Array; memory: TessellationMemory }> {
  const { default: occtImportJs } = await import('occt-import-js')
  // Open CASCADE prints its parse errors; the first one says what is wrong with the file.
  const printed: string[] = []
  const collect = (text: string) => void printed.push(text)
  // A fresh instance per file: WebAssembly memory only grows, and dropping the instance frees it. The loader finds
  // occt-import-js.wasm beside itself: in its package in dev and tests, and beside the bundled worker, where
  // `pnpm build` copies it and the worker's banner points `__dirname`, in production.
  const occt = await occtImportJs({ print: collect, printErr: collect })
  try {
    const tessellated = occt.ReadStepFile(file, STEP_TESSELLATION)
    const converterHeapBytes = occt.HEAP8.buffer.byteLength
    const jsHeapBytes = getHeapStatistics().used_heap_size
    const positions = stepPositions(tessellated)
    // The tessellator's heap, its mesh arrays, and the triangle list are all alive here, before any can be collected.
    return { positions, memory: { triangles: positions.length / 9, converterHeapBytes, jsHeapBytes, peakBytes: heldBytes() } }
  } catch (error) {
    // A model over the triangle cap read fine; it is too large, not broken, and the queue says so.
    if (error instanceof MeshTooLargeError) throw error
    const reason = printed.find((line) => line.includes('ERR'))?.replace(/^\W+|\W+$/g, '')
    const message = errorMessage(error, 'could not convert STEP file')
    throw new InvalidMeshError(reason ? `${message}: ${reason}` : message, { cause: error })
  }
}
