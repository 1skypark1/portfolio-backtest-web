import { defineConfig } from '@playwright/test'
import { e2ePort } from './tools/workspace-ports.mjs'

// The project has no @types/node, so declare the one thing used here.
declare const process: { env: Record<string, string | undefined> }

// PBL_E2E_PORT wins; else a Paradev workspace previews on the second port of its block (tools/paradev-workspace.mjs);
// else 4173.
const port = e2ePort()

// The preview never slides to the next port (--strictPort): the specs would then be served by whatever holds this one.
// A preview server that is already listening on the port is NOT reused unless PBL_E2E_REUSE=1: it may serve the build of
// another worktree or an older commit, and the specs would then pass or fail against code that is not in this checkout.
// Set PBL_E2E_REUSE=1 only for a quick local loop against a server you started from this checkout yourself.
const reuseExistingServer = process.env.PBL_E2E_REUSE === '1'

// The latency measurement (e2e/perf.spec.ts, `npm run perf:e2e`) only runs when PBL_PERF is set; it is no pass/fail gate.
const perf = Boolean(process.env.PBL_PERF)

// When a CI job already built `dist/` (e.g., via artifact download), skip rebuilding inside webServer.
const skipBuild = process.env.PBL_E2E_SKIP_BUILD === '1'
const webServerCommand = skipBuild
  ? `npm run preview -- --port ${port} --strictPort`
  : `npm run build && npm run preview -- --port ${port} --strictPort`

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  // GitHub-hosted ubuntu-24.04 runners provide 4 vCPUs; Playwright defaults to half (2), leaving cores idle.
  workers: process.env.CI ? 4 : undefined,
  ...(perf ? { grep: /@perf/ } : { grepInvert: /@perf/ }),
  // Writes the synthetic dataset the specs serve (e2e/fixtures.ts); the real data is never used.
  globalSetup: './e2e/global-setup.mjs',
  use: { baseURL: `http://localhost:${port}` },
  webServer: { command: webServerCommand, port, reuseExistingServer },
})
