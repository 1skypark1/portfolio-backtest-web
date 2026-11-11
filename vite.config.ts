import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { devPort, inWorkspace } from './tools/workspace-ports.mjs'

// A Paradev workspace serves on its own reserved port and never slides onto the next one, which is its E2E port
// (strictPort; `vite preview` inherits it). The original checkout keeps vite's fallback to the next free port.

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: devPort(), strictPort: inWorkspace() },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}'],
    // Instantiates the wasm engine from its bytes (node has no fetch for it); `npm run build:wasm` makes it.
    setupFiles: ['src/test-support/wasmSetup.ts'],
  },
})
