import { defineConfig } from '@playwright/test'

// The project has no @types/node, so declare the one thing used here.
declare const process: { env: Record<string, string | undefined> }

// PBL_E2E_PORT lets a worktree run beside another preview server; a stale preview on the default port would otherwise be reused.
const port = Number(process.env.PBL_E2E_PORT ?? 4173)

export default defineConfig({
  testDir: 'e2e',
  // Writes the synthetic dataset the specs serve (e2e/fixtures.ts); the real data is never used.
  globalSetup: './e2e/global-setup.mjs',
  use: { baseURL: `http://localhost:${port}` },
  webServer: { command: `npm run build && npm run preview -- --port ${port}`, port, reuseExistingServer: !process.env.CI && !process.env.PBL_E2E_PORT },
})
