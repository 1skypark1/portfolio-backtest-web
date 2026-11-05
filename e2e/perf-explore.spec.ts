// How long 탐색 and walk-forward take (docs/ROADMAP.md M4: "탐색 시간 실측 기록"). Not a gate: run `npm run perf:e2e`, with
// PBL_REAL_DATA_DIR=/path/to/public/data for the real dataset. The numbers are the ones the panel itself prints.

import { expect, test } from './fixtures'

declare const process: { env: Record<string, string | undefined> }

const REAL_DIR = process.env.PBL_REAL_DATA_DIR

test.use({ viewport: { width: 1440, height: 1000 } })

// M3: the same measurement under the korea tax model, which solves a yearly-netting equation at every sale and keeps a
// first-in-first-out ledger (docs/CONTRACT.md §4 호환 5). `simple` is the baseline the numbers are read against.
for (const taxMode of ['simple', 'korea'] as const) {
  test(`@perf exploration and walk-forward time, ${taxMode} tax`, async ({ page }, testInfo) => {
    test.setTimeout(300_000)
    if (REAL_DIR) {
      for (const file of ['dataset.json', 'manifest.json']) {
        await page.route(`**/data/${file}`, (route) => route.fulfill({ path: `${REAL_DIR}/${file}`, contentType: 'application/json' }))
      }
    }
    await page.goto('/')
    await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
    if (taxMode === 'korea') {
      await page.locator('.panelbar [data-p="cond"]').click()
      await page.getByTestId('tax-mode').selectOption('korea')
      await expect(page.getByTestId('tax-estimate')).toBeVisible({ timeout: 60_000 })
      await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
    }
    await page.locator('.panelbar [data-p="exp"]').click()
    const lines: string[] = []

    const plan = (await page.getByTestId('explore-plan').textContent()) ?? ''
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('explore-elapsed')).toBeVisible({ timeout: 280_000 })
    lines.push(`grid: ${plan.split('.')[0]} -> ${await page.getByTestId('explore-elapsed').textContent()}`)

    // The largest ordinary grid: all four holdings, 10%p steps (286 candidates).
    await page.getByTestId('explore-asset-SGOV').check()
    await page.getByTestId('explore-asset-GLDM').check()
    await page.getByTestId('explore-step').selectOption('10')
    const bigPlan = (await page.getByTestId('explore-plan').textContent()) ?? ''
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('explore-progress')).toHaveCount(0)
    await expect(page.getByTestId('explore-elapsed')).toBeVisible({ timeout: 280_000 })
    lines.push(`grid: ${bigPlan.split('.')[0]} -> ${await page.getByTestId('explore-elapsed').textContent()}`)

    await page.getByTestId('explore-mode').getByRole('radio', { name: 'walk-forward' }).check()
    const walkPlan = (await page.getByTestId('explore-plan').textContent()) ?? ''
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('walk-elapsed')).toBeVisible({ timeout: 280_000 })
    lines.push(`walk-forward: ${walkPlan} -> ${await page.getByTestId('walk-elapsed').textContent()}`)

    const text = `exploration time (${REAL_DIR ? 'real data' : 'fixture'}, ${taxMode} tax):\n${lines.join('\n')}`
    console.log(text)
    await testInfo.attach('exploration-time', { body: text, contentType: 'text/plain' })
  })
}
