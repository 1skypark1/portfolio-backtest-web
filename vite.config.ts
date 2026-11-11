import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { DEFAULT_DEV_PORT, devPort } from './tools/workspace-ports.mjs'

// A Paradev workspace serves on its own reserved port and never slides onto its neighbour's (strictPort); the original
// checkout keeps vite's 5173 with the usual fallback to the next free port.
const port = devPort()

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port, strictPort: port !== DEFAULT_DEV_PORT },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}'],
    // Instantiates the wasm engine from its bytes (node has no fetch for it); `npm run build:wasm` makes it.
    setupFiles: ['src/test-support/wasmSetup.ts'],
  },
})
