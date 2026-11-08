// First display of the lab: from navigation to the first KPI headline painted, median of several cold loads.
// Not a gate and not part of `npm run test:e2e`: `PBL_PERF=1 npx playwright test e2e/perf-first-display.spec.ts`,
// with PBL_REAL_DATA_DIR=/path/to/public/data for the real dataset (read only).
import { expect, test } from './fixtures'

declare const process: { env: Record<string, string | undefined> }
const REAL_DIR = process.env.PBL_REAL_DATA_DIR
const RUNS = 7

test.use({ viewport: { width: 1440, height: 1000 } })

test('@perf lab first display', async ({ page }) => {
  test.setTimeout(240_000)
  if (REAL_DIR) {
    for (const file of ['dataset.json', 'manifest.json']) {
      await page.route(`**/data/${file}`, (route) => route.fulfill({ path: `${REAL_DIR}/${file}`, contentType: 'application/json' }))
    }
  }
  const ms: number[] = []
  for (let i = 0; i < RUNS; i++) {
    await page.goto('about:blank')
    const start = Date.now()
    await page.goto('/')
    await expect(page.getByTestId('kpi-headline')).toBeVisible()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    ms.push(Date.now() - start)
  }
  const sorted = [...ms].sort((a, b) => a - b)
  console.log(`FIRSTDISPLAY ${REAL_DIR ? 'real' : 'fixture'} runs=${ms.join(',')} median=${sorted[Math.floor(RUNS / 2)]}`)
})
