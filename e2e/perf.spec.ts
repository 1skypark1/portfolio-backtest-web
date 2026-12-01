// Input latency of the Rust engine in the Worker, measured in Chromium (docs/ROADMAP.md M2: "입력 지연 실측").
// Not a pass/fail gate and not part of `npm run test:e2e` or any gate: run it with `npm run perf:e2e` (PBL_PERF=1).
//
//   npm run perf:e2e                                              the synthetic fixture (e2e/fixtures, 2000-2014)
//   PBL_REAL_DATA_DIR=/path/to/public/data npm run perf:e2e       the real dataset.json + manifest.json, read only
//
// Two numbers per edit, both read in the page:
//   * keystroke-to-render: from the key press (or the slider's input event) to the frame painted after the results of
//     that edit were applied (the lab's `data-runs` count went up, seen once per animation frame, then one more frame).
//   * roundTripMs: the BacktestView's own message-in to results-applied time for that run, and engineMs, the part spent
//     inside the worker (run conversion + wasm compare), so the difference is transfer, queueing and structured clone.
// Each edit waits for its own render before the next one, so the numbers are single edits, not a backlog.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

declare const process: { env: Record<string, string | undefined> }

const REAL_DIR = process.env.PBL_REAL_DATA_DIR
const SOURCE = REAL_DIR ? 'real data' : 'fixture'

test.use({ viewport: { width: 1440, height: 1000 } })

interface Sample {
  keyToRender: number
  roundTripMs: number
  engineMs: number
  note?: string
}

interface PerfWindow {
  __perf: { t0: number; arm(): void; done: Promise<Sample> }
}

/** Installs the page-side timer: a capture listener for the edit's start, a per-frame look for the render that answers it. */
async function install(page: Page): Promise<void> {
  await page.evaluate(() => {
    const perf = { t0: 0, done: Promise.resolve<unknown>(null), arm() {} }
    document.addEventListener('keydown', () => void (perf.t0 = performance.now()), true)
    document.addEventListener('input', (event) => void ((event.target as HTMLInputElement).type === 'range' && (perf.t0 = performance.now())), true)
    perf.arm = () => {
      const labOf = (): Element | null => document.querySelector('[data-testid="lab"]')
      const stamp = (): string | null => labOf()?.getAttribute('data-runs') ?? null
      const before = stamp()
      perf.done = new Promise((resolve) => {
        // Looked at once per frame: the first frame that shows a new stamp is the one that drew the result, so the next
        // frame callback runs after that paint.
        const look = (): void => {
          const now = stamp()
          if (now === null || now === before) return void requestAnimationFrame(look)
          const read = (name: string): number => Number(labOf()?.getAttribute(name))
          requestAnimationFrame(() => resolve({ keyToRender: performance.now() - perf.t0, roundTripMs: read('data-round-trip-ms'), engineMs: read('data-engine-ms') }))
        }
        requestAnimationFrame(look)
        // An edit that never produces a run would hang the measurement; say what the page looked like instead.
        setTimeout(() => resolve({ keyToRender: Number.NaN, roundTripMs: Number.NaN, engineMs: Number.NaN, note: `no render in 10 s, runs ${before}, lab ${labOf()?.outerHTML.slice(0, 160)}` }), 10_000)
      })
    }
    ;(window as unknown as PerfWindow).__perf = perf as unknown as PerfWindow['__perf']
  })
}

// Edits run back to back: each waits for its own render, then the next starts. `PBL_PERF_PAUSE_MS=120` puts a fast
// typist's pause between them (the sensitivity run that follows a render then has finished before the next edit).
const PAUSE_MS = Number(process.env.PBL_PERF_PAUSE_MS ?? 0)

/** Arms the timer, runs `edit`, and returns the sample of the render that answered it. */
async function measure(page: Page, edit: () => Promise<void>): Promise<Sample> {
  if (PAUSE_MS > 0) await page.waitForTimeout(PAUSE_MS)
  await page.evaluate(() => (window as unknown as PerfWindow).__perf.arm())
  await edit()
  const sample = await page.evaluate(() => (window as unknown as PerfWindow).__perf.done)
  if (sample.note) throw new Error(sample.note)
  return sample
}

function percentile(sorted: number[], p: number): number {
  const rank = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, rank)]!
}

function summarise(label: string, samples: Sample[]): Record<string, number | string> {
  const row: Record<string, number | string> = { source: SOURCE, label, n: samples.length }
  for (const [name, pick] of [
    ['keyToRender', (s: Sample) => s.keyToRender],
    ['roundTripMs', (s: Sample) => s.roundTripMs],
    ['engineMs', (s: Sample) => s.engineMs],
  ] as const) {
    const sorted = samples.map(pick).sort((a, b) => a - b)
    row[`${name} p50`] = Number(percentile(sorted, 50).toFixed(1))
    row[`${name} p95`] = Number(percentile(sorted, 95).toFixed(1))
    row[`${name} max`] = Number(sorted[sorted.length - 1]!.toFixed(1))
  }
  return row
}

test('@perf input latency: weights and options', async ({ page }, testInfo) => {
  test.setTimeout(240_000)
  if (REAL_DIR) {
    // Registered after the fixture's routes, so these win: the real files, served read only.
    for (const file of ['dataset.json', 'manifest.json']) {
      await page.route(`**/data/${file}`, (route) => route.fulfill({ path: `${REAL_DIR}/${file}`, contentType: 'application/json' }))
    }
  }

  await page.goto('/')
  await expect(page.getByTestId('kpi-headline')).toBeVisible()
  await expect(page.getByTestId('lab')).toHaveAttribute('data-engine-mode', 'worker')

  // A typical load: two portfolios over the whole history, semiannual rebalancing.
  await page.getByTestId('add-portfolio').selectOption({ label: 'S&P 500 100% (SPY)' })
  await expect(page.getByTestId('portfolio-card')).toHaveCount(2)
  await page.locator('.panelbar [data-p="cond"]').click()
  await page.getByTestId('period-presets').getByRole('radio', { name: '2000년부터' }).check()
  await page.getByTestId('rebalance-controls').getByTestId('rule-select').selectOption({ label: '반기' })
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible()

  await install(page)

  /* ---- options: every keystroke of an amount is one edit ---- */
  const options: Sample[] = []
  for (const [testId, digits] of [
    ['initial-amount', '1234567890'],
    ['monthly-amount', '1234567890'],
    ['initial-amount', '9876543210'],
    ['monthly-amount', '9876543210'],
  ] as const) {
    const field = page.getByTestId(testId)
    await field.focus() // focusing selects the whole amount, so the first digit replaces it
    for (const digit of digits) options.push(await measure(page, () => page.keyboard.press(digit)))
  }

  /* ---- weights: two sliders moved together keep the sum at 100; the second move is the edit that completes a valid portfolio ---- */
  await page.locator('.panelbar [data-p="comp"]').click()
  const card = page.getByTestId('portfolio-card').first()
  const slider = (assetId: string) => card.locator(`[data-testid="asset-row"][data-asset-id="${assetId}"] [data-testid="weight-slider"]`)
  await expect(slider('QQQM')).toBeVisible()
  const weightAll: Sample[] = []
  const weightValid: Sample[] = []
  // QQQM + SGOV hold 65 together (50 + 15). Each pair moves the first slider, which leaves the sum off 100 and the screen on
  // its last good result, then the second, which makes the sum 100 again and is the edit a user waits for.
  const splits = Array.from({ length: 32 }, (_, i) => 30 + ((i * 7) % 31))
  let current = 50
  for (const qqqm of splits) {
    if (qqqm === current) continue
    weightAll.push(await measure(page, () => slider('QQQM').fill(String(qqqm))))
    const completing = await measure(page, () => slider('SGOV').fill(String(65 - qqqm)))
    weightAll.push(completing)
    weightValid.push(completing)
    current = qqqm
  }
  await expect(card.getByTestId('weight-total')).toContainText('100')

  const rows = [summarise('option keystroke', options), summarise('weight slider move (any)', weightAll), summarise('weight edit completing a valid sum', weightValid)]
  const period = (await page.getByTestId('period-readout').innerText()).replace(/\s+/g, ' ')
  const text = JSON.stringify({ source: SOURCE, period, rows }, null, 2)
  await testInfo.attach('latency.json', { body: text, contentType: 'application/json' })
  console.log(`PERF ${SOURCE}, ${period}\n${rows.map((r) => JSON.stringify(r)).join('\n')}`)
  expect(options.length).toBeGreaterThanOrEqual(30)
  expect(weightValid.length).toBeGreaterThanOrEqual(30)
})
