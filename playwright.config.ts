import { defineConfig } from '@playwright/test'

// The project has no @types/node, so declare the one thing used here.
declare const process: { env: Record<string, string | undefined> }

// PBL_E2E_PORT lets a worktree run beside another preview server; a stale preview on the default port would otherwise be reused.
const port = Number(process.env.PBL_E2E_PORT ?? 4173)

// The latency measurement (e2e/perf.spec.ts, `npm run perf:e2e`) only runs when PBL_PERF is set; it is no pass/fail gate.
const perf = Boolean(process.env.PBL_PERF)

export default defineConfig({
  testDir: 'e2e',
  ...(perf ? { grep: /@perf/ } : { grepInvert: /@perf/ }),
  // Writes the synthetic dataset the specs serve (e2e/fixtures.ts); the real data is never used.
  globalSetup: './e2e/global-setup.mjs',
  use: { baseURL: `http://localhost:${port}` },
  webServer: { command: `npm run build && npm run preview -- --port ${port}`, port, reuseExistingServer: !process.env.CI && !process.env.PBL_E2E_PORT },
})
