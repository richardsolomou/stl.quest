// Only the part of occt-import-js the asset worker calls. An ambient module cannot import the domain types by a relative
// path, so the result is spelled out here and checked against `TessellatedStep` where `tessellateStep` returns it.
declare module 'occt-import-js' {
  type Mesh = { attributes: { position: { array: ArrayLike<number> } }; index: { array: ArrayLike<number> } }

  type OcctModule = {
    /** A view of the module's WebAssembly memory, whose buffer is the heap at its current size. */
    HEAP8: Int8Array
    ReadStepFile(content: Uint8Array, params: Record<string, string | number> | null): { success: boolean; meshes?: Mesh[] }
  }

  export default function occtImportJs(module?: { print?: (text: string) => void; printErr?: (text: string) => void }): Promise<OcctModule>
}
