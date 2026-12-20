import { errorMessage } from '../../core/error'
import { STEP_TESSELLATION, stepPositions } from '../../core/mesh/step'
import { InvalidMeshError, MeshTooLargeError } from '../../core/mesh/stl'

/** Tessellates a STEP file with Open CASCADE into one triangle list in millimetres, every assembly body included. */
export async function tessellateStep(file: Uint8Array): Promise<Float32Array> {
  const { default: occtImportJs } = await import('occt-import-js')
  // Open CASCADE prints its parse errors; the first one says what is wrong with the file.
  const printed: string[] = []
  const collect = (text: string) => void printed.push(text)
  // A fresh instance per file: WebAssembly memory only grows, and dropping the instance frees it. The loader finds
  // occt-import-js.wasm beside itself: in its package in dev and tests, and beside the bundled worker, where
  // `pnpm build` copies it and the worker's banner points `__dirname`, in production.
  const occt = await occtImportJs({ print: collect, printErr: collect })
  try {
    return stepPositions(occt.ReadStepFile(file, STEP_TESSELLATION))
  } catch (error) {
    // A model over the triangle cap read fine; it is too large, not broken, and the queue says so.
    if (error instanceof MeshTooLargeError) throw error
    const reason = printed.find((line) => line.includes('ERR'))?.replace(/^\W+|\W+$/g, '')
    const message = errorMessage(error, 'could not convert STEP file')
    throw new InvalidMeshError(reason ? `${message}: ${reason}` : message, { cause: error })
  }
}
