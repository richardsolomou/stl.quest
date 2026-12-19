import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { errorMessage } from '../../core/error'
import { STEP_TESSELLATION, stepPositions } from '../../core/mesh/step'
import { InvalidMeshError } from '../../core/mesh/stl'

const WASM_FILE = 'occt-import-js.wasm'

// `pnpm build` copies the WebAssembly file beside the bundled asset worker; dev and tests read it from the package.
function wasmPath() {
  for (const candidate of [`./${WASM_FILE}`, `../${WASM_FILE}`, `../../${WASM_FILE}`]) {
    const resolved = fileURLToPath(new URL(candidate, import.meta.url))
    if (fs.existsSync(resolved)) return resolved
  }
  return createRequire(import.meta.url).resolve(`occt-import-js/dist/${WASM_FILE}`)
}

/** Tessellates a STEP file with Open CASCADE into one triangle list in millimetres, every assembly body included. */
export async function tessellateStep(file: Uint8Array): Promise<Float32Array> {
  const { default: occtImportJs } = await import('occt-import-js')
  // Open CASCADE prints its parse errors; the first one says what is wrong with the file.
  const printed: string[] = []
  const collect = (text: string) => void printed.push(text)
  // A fresh instance per file: WebAssembly memory only grows, and dropping the instance frees it.
  const occt = await occtImportJs({ wasmBinary: new Uint8Array(await fs.promises.readFile(wasmPath())), print: collect, printErr: collect })
  try {
    return stepPositions(occt.ReadStepFile(file, STEP_TESSELLATION))
  } catch (error) {
    const reason = printed.find((line) => line.includes('ERR'))?.replace(/^\W+|\W+$/g, '')
    const message = errorMessage(error, 'could not convert STEP file')
    throw new InvalidMeshError(reason ? `${message}: ${reason}` : message, { cause: error })
  }
}
