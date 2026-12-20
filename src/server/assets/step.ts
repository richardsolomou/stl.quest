import { getHeapStatistics } from 'node:v8'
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
