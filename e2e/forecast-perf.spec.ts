// Time of one forecast (5,000 paths, the run with 2 %p lower expected return included), the acceptance measurement of
// issue #129. Not a pass/fail gate and not part of `npm run test:e2e`: like e2e/perf.spec.ts it only runs with PBL_PERF.
//
//   PBL_REAL_DATA_DIR="$PWD/public/data" PBL_PERF=1 npx playwright test e2e/forecast-perf.spec.ts --trace off --reporter=list
//
// Without PBL_REAL_DATA_DIR it runs on the synthetic fixture, whose numbers are not the acceptance measurement.

import { expect, test } from './fixtures'

declare const process: { env: Record<string, string | undefined> }

const REAL_DIR = process.env.PBL_REAL_DATA_DIR

test('@perf forecast: time of 5,000 paths and the lab while it runs', async ({ page }) => {
  test.setTimeout(300_000)
  if (REAL_DIR) {
    // Registered after the fixture's routes, so these win: the real files, served read only.
    for (const file of ['dataset.json', 'manifest.json']) {
      await page.route(`**/data/${file}`, (route) => route.fulfill({ path: `${REAL_DIR}/${file}`, contentType: 'application/json' }))
    }
  }
  await page.goto('/')
  await page.waitForSelector('[data-testid="display"]', { timeout: 60_000 })
  await page.getByTestId('tab-forecast').click()
  for (const [id, value] of [['fc-current-age', '30'], ['fc-retirement-age', '55'], ['fc-asset-a1-amount', '100000000'], ['fc-income-i1-amount', '4500000'], ['fc-expense-e1-amount', '3000000']] as const) {
    await page.getByTestId(id).fill(value)
    await page.getByTestId(id).press('Tab')
  }
  await page.getByTestId('fc-asset-a1-portfolio').selectOption({ index: 1 })
  // Start a second lab calculation while the forecast (30 to 95 years old) is still running.
  await page.getByTestId('tab-lab').click()
  const lab = page.getByTestId('lab')
  const runs = Number(await lab.getAttribute('data-runs'))
  await page.getByTestId('add-portfolio').selectOption({ index: 1 })
  await expect.poll(async () => Number(await lab.getAttribute('data-runs')), { timeout: 60_000 }).toBeGreaterThan(runs)
  const forecast = page.getByTestId('forecast')
  const labDuringForecast = (await forecast.getAttribute('data-stale')) === 'true'
  const labMs = await lab.getAttribute('data-round-trip-ms')

  await page.getByTestId('tab-forecast').click()
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 240_000 })
  await expect(forecast).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  const answer = page.getByTestId('forecast-answer')
  const searchStarted = Date.now()
  await expect(answer).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  await expect(page.getByTestId('forecast-earliest')).not.toHaveText('찾는 중', { timeout: 240_000 })
  console.log(`[${REAL_DIR ? 'real data' : 'fixture'}] retirement search shown ${Date.now() - searchStarted} ms after the first result: ${await page.getByTestId('forecast-earliest').textContent()}`)
  // A change while a search is running: the new first result does not wait for it, and the screen keeps answering.
  const change = async (value: string) => {
    await page.getByTestId('fc-end-age').fill(value)
    await page.getByTestId('fc-end-age').press('Tab')
  }
  await change('96')
  await expect(forecast).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  await page.waitForTimeout(800) // past the debounce: the search for 96 is running
  const searchRunning = (await answer.getAttribute('data-stale')) === 'true'
  const editStarted = Date.now()
  await change('97')
  await expect(forecast).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  console.log(`first result of a change made ${searchRunning ? 'during' : 'after'} a search: ${Date.now() - editStarted} ms`)
  await expect(answer).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  console.log(`its search: ${Date.now() - editStarted} ms after the change`)
  // The heaviest combination (#134): the base plan and two crash scenarios, with the retirement search on all three.
  const added = Date.now()
  await page.getByTestId('fc-add-scenario').click()
  await page.getByTestId('fc-add-scenario').click()
  const panel = page.getByTestId('forecast-scenarios')
  await expect(panel.getByTestId('forecast-compare').locator('thead th')).toHaveCount(4, { timeout: 240_000 })
  await expect(panel).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  console.log(`two scenarios compared ${Date.now() - added} ms after they were added`)
  await expect(panel).toHaveAttribute('data-searched', 'true', { timeout: 240_000 })
  console.log(`their retirement ages found ${Date.now() - added} ms after they were added`)
  // With both scenarios there, a change still shows the base plan first.
  const edited = Date.now()
  await change('96')
  await expect(forecast).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  console.log(`base first result of a change with two scenarios: ${Date.now() - edited} ms`)
  await expect(panel).toHaveAttribute('data-stale', 'false', { timeout: 240_000 })
  await expect(panel).toHaveAttribute('data-searched', 'true', { timeout: 240_000 })
  console.log(`everything settled ${Date.now() - edited} ms after the change`)
  console.log(
    `[${REAL_DIR ? 'real data' : 'fixture'}] forecast round trip: ${await forecast.getAttribute('data-elapsed-ms')} ms; lab run during it: ${labMs} ms (forecast still running when it finished: ${labDuringForecast})`,
  )
  console.log(await page.getByTestId('forecast-limits').locator('.note').first().textContent())
})
