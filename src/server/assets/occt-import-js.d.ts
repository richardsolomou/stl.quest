// Only the part of occt-import-js the asset worker calls. An ambient module cannot import the domain types by a relative
// path, so the result is spelled out here and checked against `TessellatedStep` where `tessellateStep` returns it.
declare module 'occt-import-js' {
  type Mesh = { attributes: { position: { array: ArrayLike<number> } }; index: { array: ArrayLike<number> } }

  type OcctModule = {
    ReadStepFile(content: Uint8Array, params: Record<string, string | number> | null): { success: boolean; meshes?: Mesh[] }
  }

  export default function occtImportJs(module?: {
    wasmBinary?: Uint8Array
    print?: (text: string) => void
    printErr?: (text: string) => void
  }): Promise<OcctModule>
}
