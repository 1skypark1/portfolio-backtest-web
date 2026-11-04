// vitest setup file (vite.config.ts): instantiates the wasm engine from its bytes, since node has no `fetch` for a file URL.
// `loadWasm()` in app code then finds the module ready.

import { readFileSync } from 'node:fs'
import { initSync } from '../wasm/pkg/pbl_wasm.js'

initSync({ module: readFileSync(new URL('../wasm/pkg/pbl_wasm_bg.wasm', import.meta.url)) })
