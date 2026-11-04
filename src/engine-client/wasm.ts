// The one place that initialises the wasm module. Browser and Worker fetch the .wasm that Vite bundles next to the
// glue (`new URL('pbl_wasm_bg.wasm', import.meta.url)` inside it). vitest has no fetch for it, so the test setup
// (src/test-support/wasmSetup.ts) initialises it from bytes first and `init()` then returns at once.

import init, * as pkg from '../wasm/pkg/pbl_wasm.js'

export type Wasm = typeof pkg

let ready: Promise<Wasm> | null = null

/** Resolves once the module is instantiated (once per thread). A failed attempt is retried by the next call. */
export function loadWasm(): Promise<Wasm> {
  ready ??= init().then(
    () => pkg,
    (error: unknown) => {
      ready = null
      throw error
    },
  )
  return ready
}
