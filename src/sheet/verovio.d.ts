// Public subset used by the modular Verovio 5.6.0 worker.
declare module 'verovio/wasm' {
  export default function createVerovioModule(): Promise<unknown>
}
declare module 'verovio/esm' {
  export class VerovioToolkit {
    constructor(module: unknown)
    setOptions(options: Record<string, string | boolean | number>): void
    loadData(xml: string): boolean
    getPageCount(): number
    renderToSVG(page: number): string
    destroy(): void
  }
}
