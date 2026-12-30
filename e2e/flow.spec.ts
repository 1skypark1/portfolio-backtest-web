// The completion flow of docs/SPEC_UI.md "완료 흐름" (docs/ui-review-2026-11.md INT-05), 13 steps, on the synthetic fixture.
// Every wait is on state the page shows (results rendered, stale flag cleared, text changed), never on a timer, so the
// spec holds when the engine moves behind an asynchronous Worker.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'

const FIRST_DATE = '2000-01-03'
const LAST_DATE = '2014-12-31'
const BASE_NAME = 'QQQM 50 / SCHD 25 / SGOV 15 / GLDM 10'
const QLD_NAME = 'QLD 50 / SCHD 25 / SGOV 15 / GLDM 10'
const EDITED_NAME = 'QLD 40 / SCHD 25 / SGOV 25 / GLDM 10'

test.use({ viewport: { width: 1440, height: 1000 } })

/** The run on screen is current: no newer edit is waiting, and a result is drawn. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('kpi-headline')).toBeVisible()
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible()
}

const headline = (page: Page): Locator => page.getByTestId('kpi-headline')
const card = (page: Page, index: number): Locator => page.getByTestId('portfolio-card').nth(index)
const kpi = (page: Page, id: string): Locator => page.getByTestId(`kpi-${id}`).locator('.read__value')

async function openPanel(page: Page, key: 'comp' | 'cond'): Promise<void> {
  await page.locator(`.panelbar [data-p="${key}"]`).click()
  await expect(page.locator(`.panelbar [data-p="${key}"]`)).toHaveAttribute('aria-selected', 'true')
}

async function setWeight(page: Page, index: number, assetId: string, value: string): Promise<void> {
  const row = card(page, index).locator(`[data-testid="asset-row"][data-asset-id="${assetId}"]`)
  await row.locator('input[data-testid="weight-input"]').fill(value)
  await page.keyboard.press('Tab')
}

test('the 13-step completion flow', async ({ page }) => {
  await test.step('1. open the app', async () => {
    await page.goto('/')
    await expect(page.getByTestId('missing-data')).toHaveCount(0)
    await settled(page)
    // The Rust engine runs in its own Worker: the in-process fallback is for pages that cannot start one, and a run that
    // quietly landed there would block the screen while it computes.
    await expect(page.getByTestId('lab')).toHaveAttribute('data-engine-mode', 'worker')
    await expect(page.getByTestId('lab')).toHaveAttribute('data-round-trip-ms', /^\d+(\.\d+)?$/)
    await expect(page.getByTestId('lab')).toHaveAttribute('data-runs', /^[1-9]\d*$/)
  })

  await test.step('2-3. the default portfolio is QQQM 50, SCHD 25, SGOV 15, GLDM 10', async () => {
    await expect(page.getByTestId('portfolio-card')).toHaveCount(1)
    await expect(card(page, 0).getByTestId('portfolio-name')).toHaveValue(BASE_NAME)
    const rows = card(page, 0).getByTestId('asset-row')
    await expect(rows).toHaveCount(4)
    const expected: Record<string, string> = { QQQM: '50', SCHD: '25', SGOV: '15', GLDM: '10' }
    for (const [id, weight] of Object.entries(expected)) {
      await expect(card(page, 0).locator(`[data-testid="asset-row"][data-asset-id="${id}"] input[data-testid="weight-input"]`)).toHaveValue(weight)
    }
    await expect(card(page, 0).getByTestId('weight-total')).toContainText('100')
  })

  await test.step('4. add S&P 500 100% to compare', async () => {
    await page.getByTestId('add-portfolio').selectOption({ label: 'S&P 500 100% (SPY)' })
    await expect(page.getByTestId('portfolio-card')).toHaveCount(2)
    await expect(card(page, 1).getByTestId('portfolio-name')).toHaveValue('S&P 500 100% (SPY)')
    await expect(card(page, 1).getByTestId('card-live')).toContainText('CAGR')
    await settled(page)
  })

  await test.step('5. the period is 2000-01-03 to the latest day', async () => {
    await openPanel(page, 'cond')
    await page.getByTestId('period-presets').getByRole('radio', { name: '2000년부터' }).check()
    await expect(page.getByTestId('period-readout')).toContainText(`${FIRST_DATE} ~ ${LAST_DATE}`)
  })

  await test.step('6. rebalance semiannually', async () => {
    const rule = page.getByTestId('rebalance-controls').getByTestId('rule-select')
    await rule.selectOption({ label: '반기' })
    await expect(rule).toHaveValue('semiannual')
    await settled(page)
  })

  let cagrBefore = ''
  await test.step('7. cumulative value, CAGR, volatility and MDD are shown', async () => {
    // Make the first portfolio the one on the display.
    await openPanel(page, 'comp')
    await card(page, 0).getByTestId('portfolio-name').click()
    await expect(headline(page)).toContainText(BASE_NAME)
    await settled(page)
    await expect(headline(page)).toContainText(`${FIRST_DATE} ~ ${LAST_DATE}`)
    for (const id of ['final', 'cagr', 'vol', 'mdd']) await expect(kpi(page, id)).toHaveText(/\d/)
    await expect(kpi(page, 'mdd')).toHaveText(/%/)
    cagrBefore = await kpi(page, 'cagr').innerText()
  })

  await test.step('8-9. swap QQQM for QLD and the result and charts recalculate', async () => {
    await card(page, 0).locator('[data-testid="asset-row"][data-asset-id="QQQM"]').getByTestId('asset-swap').selectOption('QLD')
    await expect(card(page, 0).getByTestId('portfolio-name')).toHaveValue(QLD_NAME)
    await expect(headline(page)).toContainText(QLD_NAME)
    await settled(page)
    await expect(kpi(page, 'cagr')).not.toHaveText(cagrBefore)
    await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible()
  })

  await test.step('10. editing the weights recalculates', async () => {
    const cagrQld50 = await kpi(page, 'cagr').innerText()
    // Two edits: the sum is off 100% in between and the card says so, then it is whole again.
    await setWeight(page, 0, 'QLD', '40')
    await expect(card(page, 0).getByTestId('card-problem')).toBeVisible()
    await expect(card(page, 0).getByTestId('weight-total')).toContainText('부족')
    await setWeight(page, 0, 'SGOV', '25')
    await expect(card(page, 0).getByTestId('portfolio-name')).toHaveValue(EDITED_NAME)
    await expect(headline(page)).toContainText(EDITED_NAME)
    await expect(card(page, 0).getByTestId('card-problem')).toHaveCount(0)
    await settled(page)
    await expect(kpi(page, 'cagr')).not.toHaveText(cagrQld50)
  })

  await test.step('11. replaced and synthetic data before the real history is shown', async () => {
    const line = page.getByTestId('reliability-line')
    await expect(line).toContainText('대체·합성')
    await expect(page.getByTestId('trust-share')).not.toHaveText(/100%/)
    // The leveraged fund is built from a formula before it traded, and the page says so.
    await expect(page.getByTestId('notice-leverage')).toContainText('QLD')
    await expect(page.getByTestId('reliability-summary').getByTestId('actual-share')).not.toHaveText('100%')
    await expect(page.getByTestId('level-bar').first()).toBeVisible()
    // The SCHD sensitivity is computed in the engine worker after the main run, so its rows arrive on their own.
    await expect(page.getByTestId('sensitivity-row').first()).toBeAttached()
    await expect(page.getByTestId('sensitivity-table')).toContainText('SCHD')
  })

  await test.step('12. switch to real-ETF-only data', async () => {
    await openPanel(page, 'cond')
    await page.getByTestId('data-mode').getByRole('radio', { name: '실제 ETF 데이터만' }).check()
    await expect(page.getByTestId('reliability-summary')).toHaveAttribute('data-actual-only', 'true')
    await settled(page)
    // SGOV and QLD trade for real only from 2010 and 2006: the start moves to the latest of them, and says so.
    await expect(page.getByTestId('period-readout')).toContainText(`2010-01-04 ~ ${LAST_DATE}`)
    await expect(page.getByTestId('actual-only-hint')).toContainText('조정')
    await expect(page.getByTestId('reliability-line')).toContainText('전 구간이 실제 상품 실적')
  })

  await test.step('13. the saved state is restored after reopening', async () => {
    // The store writes after a short delay; wait for the write, not for time.
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('pbl.state') ?? ''))
      .toContain('actualOnly')
    await expect.poll(() => page.evaluate(() => localStorage.getItem('pbl.state') ?? '')).toContain('QLD')
    await page.reload()
    await settled(page)
    await expect(page.getByTestId('portfolio-card')).toHaveCount(2)
    await expect(card(page, 0).getByTestId('portfolio-name')).toHaveValue(EDITED_NAME)
    await expect(card(page, 1).getByTestId('portfolio-name')).toHaveValue('S&P 500 100% (SPY)')
    await expect(headline(page)).toContainText(`2010-01-04 ~ ${LAST_DATE}`)
    await expect(page.getByTestId('reliability-summary')).toHaveAttribute('data-actual-only', 'true')
    await openPanel(page, 'cond')
    await expect(page.getByTestId('data-mode').getByRole('radio', { name: '실제 ETF 데이터만' })).toBeChecked()
  })
})
