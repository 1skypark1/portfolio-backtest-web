import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}'],
    // Instantiates the wasm engine from its bytes (node has no fetch for it); `npm run build:wasm` makes it.
    setupFiles: ['src/test-support/wasmSetup.ts'],
  },
})
