// M3 on the screen (docs/m3/README.md "M3-5 UI"): the contribution and tax-mode controls, the per-asset limits, the korea
// tax estimate table, and exploration without limits. Runs on the synthetic fixture, so every number here is a fixture's.
// Waits are on state the page shows, never on a timer.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

const VIEWPORTS = [
  { name: 'phone 390', width: 390, height: 844 },
  { name: 'iPad portrait 820', width: 820, height: 1180 },
  { name: 'iPad landscape 1180', width: 1180, height: 820 },
  { name: 'desktop 1440', width: 1440, height: 900 },
  { name: 'Split View 320', width: 320, height: 700 },
  { name: 'Split View 507', width: 507, height: 900 },
  { name: 'Split View 694', width: 694, height: 900 },
] as const

async function open(page: Page): Promise<void> {
  await page.goto('/')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the real dataset is not in public/data')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
}

async function openPanel(page: Page, key: 'comp' | 'cond' | 'exp' | 'res'): Promise<void> {
  const button = page.locator(`.panelbar [data-p="${key}"]`)
  if (await button.isVisible()) await button.click()
}

const card = (page: Page): Locator => page.getByTestId('portfolio-card').first()

/** Types into a field and leaves it, as a user does; the result follows the committed value. */
async function enter(field: Locator, value: string, page: Page): Promise<void> {
  await field.fill(value)
  await page.keyboard.press('Tab')
}

async function pickBand(page: Page): Promise<void> {
  await card(page).getByTestId('rule-select').selectOption('band')
}

async function noSidewaysScroll(page: Page, where: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${where}: page`).toBe(true)
  expect(await overflowOffenders(page), where).toEqual([])
}

for (const vp of VIEWPORTS) {
  test.describe(`M3 controls at ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } })

    test('fit with korea, shortfall, an open limits editor and the estimate table', async ({ page }) => {
      test.setTimeout(60_000)
      await open(page)

      await openPanel(page, 'cond')
      await page.getByTestId('tax-mode').selectOption('korea')
      await page.getByTestId('contribution-policy').selectOption('shortfall')
      await expect(page.getByTestId('korea-fields')).toBeVisible()
      // What the shortfall policy does opens from the "?" beside its name (#42).
      await expect(page.getByTestId('contribution-note')).toHaveCount(0)
      await page.getByRole('button', { name: '월 납입 방식 설명' }).click()
      await expect(page.locator('.tip__pop')).toContainText('가장 모자란 종목부터 사서')
      await page.keyboard.press('Escape')
      await noSidewaysScroll(page, 'conditions')

      await openPanel(page, 'comp')
      await card(page).getByTestId('bounds-editor').locator('summary').click()
      await expect(card(page).getByTestId('bounds-row')).toHaveCount(4)
      await expect(card(page).getByTestId('bounds-unused')).toBeVisible()
      await pickBand(page)
      await enter(card(page).getByTestId('bounds-row').first().getByTestId('bound-min'), '40', page)
      await enter(card(page).getByTestId('bounds-row').first().getByTestId('bound-max'), '60', page)
      // A limit that does not enclose the target is worded on the row at once.
      await enter(card(page).getByTestId('bounds-row').nth(1).getByTestId('bound-min'), '30', page)
      await expect(card(page).getByTestId('bounds-hint')).toContainText('하한 30%가 목표 25%보다 큽니다')
      await noSidewaysScroll(page, 'composition with limits and a hint')
      await enter(card(page).getByTestId('bounds-row').nth(1).getByTestId('bound-min'), '', page)
      await expect(card(page).getByTestId('bounds-hint')).toHaveCount(0)

      await openPanel(page, 'res')
      await expect(page.getByTestId('tax-estimate')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('tax-badge')).toHaveText('추정')
      await noSidewaysScroll(page, 'results with the estimate table')

      await openPanel(page, 'exp')
      await expect(page.getByTestId('explore-bounds-note')).toContainText('탐색은 종목별 상하한을 적용하지 않습니다')
      await noSidewaysScroll(page, 'exploration with the limits note')
    })
  })
}

test.describe('the korea flow', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('switching to korea sets the rate to 22 and shows the estimate table; switching back restores the rate', async ({ page }) => {
    test.setTimeout(60_000)
    await open(page)
    await openPanel(page, 'cond')
    // The simple model is the default (Q8): no korea fields, no estimate.
    await expect(page.getByTestId('tax-mode')).toHaveValue('simple')
    await expect(page.getByTestId('contribution-policy')).toHaveValue('target')
    await expect(page.getByTestId('korea-fields')).toHaveCount(0)
    await expect(page.getByTestId('tax-estimate')).toHaveCount(0)
    await enter(page.getByTestId('tax-rate'), '10', page)
    await expect(page.getByTestId('tax-rate')).toHaveValue('10')

    await page.getByTestId('tax-mode').selectOption('korea')
    await expect(page.getByTestId('tax-rate')).toHaveValue('22')
    await expect(page.getByTestId('tax-deduction')).toHaveValue('2,500,000')
    await expect(page.getByTestId('dividend-withholding')).toHaveValue('15')

    const panel = page.getByTestId('tax-estimate')
    await expect(panel).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
    // "추정" is said before anything else, and the engine's own warning is on screen too.
    await expect(page.getByTestId('tax-badge')).toHaveText('추정')
    await expect(page.getByTestId('tax-lead')).toContainText('추정입니다')
    await expect(page.locator('[data-testid="run-warning"][data-code="tax_is_estimate"]')).toBeVisible()
    // The 2000-2014 fixture: one row per calendar year, then the total.
    await expect(panel.getByTestId('tax-row')).toHaveCount(15)
    await expect(panel.getByTestId('tax-total')).toBeVisible()
    // The FIFO columns carry numbers, and a missing value would read "없음", not 0.
    const firstSale = panel.getByTestId('tax-row').filter({ hasText: '₩' }).first()
    await expect(firstSale).not.toContainText('없음')
    await expect(panel.getByTestId('tax-total')).not.toContainText('없음')
    await expect(panel.getByTestId('tax-unrealized')).toContainText('이동평균')
    await expect(panel.getByTestId('tax-unrealized')).toContainText('선입선출')
    // Q6 and the assumptions list of CONTRACT "가정 목록".
    await expect(panel.getByTestId('tax-withholding-note')).toContainText('원천징수는 경로에 반영하지 않음: 분배가 많은 쪽이 유리하게 보입니다')
    await expect(panel.getByTestId('tax-assumptions').locator('li')).toHaveCount(7)
    await expect(panel.getByTestId('tax-assumptions')).toContainText('손실 이월공제는 없습니다')
    await expect(panel.getByTestId('tax-assumptions')).toContainText('세무 자문이 아닙니다')

    // The income-tax column heads name both methods side by side.
    await expect(panel.locator('thead')).toContainText('이동평균')
    await expect(panel.locator('thead')).toContainText('선입선출')

    await page.getByTestId('tax-mode').selectOption('simple')
    await expect(page.getByTestId('tax-rate')).toHaveValue('10')
    await expect(page.getByTestId('korea-fields')).toHaveCount(0)
    await expect(page.getByTestId('tax-estimate')).toHaveCount(0)
  })

  test('a deduction that covers every gain leaves the tax at zero and still shows the table', async ({ page }) => {
    test.setTimeout(60_000)
    await open(page)
    await openPanel(page, 'cond')
    await page.getByTestId('tax-mode').selectOption('korea')
    await enter(page.getByTestId('tax-deduction'), '1,000,000,000,000', page)
    const panel = page.getByTestId('tax-estimate')
    await expect(panel).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
    await expect(panel.getByTestId('tax-total')).toContainText('₩0')
    await expect(panel.getByTestId('tax-assumptions')).toContainText('₩1,000,000,000,000')
  })
})

test.describe('per-asset limits', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('a limit that excludes the target keeps the last result on screen and clears once fixed; limits need band or composite', async ({ page }) => {
    test.setTimeout(60_000)
    await open(page)
    await openPanel(page, 'comp')
    const editor = card(page).getByTestId('bounds-editor')
    await editor.locator('summary').click()
    // The default rule is semiannual: the limits would do nothing, and the screen says so.
    await expect(editor.getByTestId('bounds-unused')).toContainText('상하한을 쓰지 않습니다')
    await pickBand(page)
    await expect(editor.getByTestId('bounds-unused')).toHaveCount(0)
    await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
    const cagrBefore = await page.getByTestId('kpi-cagr').innerText()

    const qqqm = editor.getByTestId('bounds-row').first()
    // Target 50 against a lower limit of 60: the client-side hint appears at once, then the engine's refusal.
    await enter(qqqm.getByTestId('bound-min'), '60', page)
    await expect(editor.getByTestId('bounds-hint')).toContainText('하한 60%가 목표 50%보다 큽니다')
    await expect(page.getByTestId('reliability-line')).toHaveAttribute('data-held', 'true')
    await expect(card(page).getByTestId('card-problem')).toBeVisible()
    expect(await page.getByTestId('kpi-cagr').innerText()).toBe(cagrBefore)

    await enter(qqqm.getByTestId('bound-min'), '40', page)
    await expect(editor.getByTestId('bounds-hint')).toHaveCount(0)
    await expect(page.getByTestId('reliability-line')).not.toHaveAttribute('data-held', 'true')
    await expect(card(page).getByTestId('card-problem')).toHaveCount(0)
    await expect(editor.locator('summary')).toContainText('1개 설정')

    // Back to a calendar rule: the limit stays typed, and the screen says it no longer counts.
    await card(page).getByTestId('rule-select').selectOption('annual')
    await expect(editor.getByTestId('bounds-unused')).toContainText('입력한 상하한은 계산에 반영되지 않습니다')
  })

  test('exploration and walk-forward run without the limits and say so', async ({ page }) => {
    test.setTimeout(120_000)
    await open(page)
    await openPanel(page, 'comp')
    await card(page).getByTestId('bounds-editor').locator('summary').click()
    await pickBand(page)
    // QQQM 50 with limits 45..55. Candidates move it, which would be refused if the limits were passed on.
    const qqqm = card(page).getByTestId('bounds-row').first()
    await enter(qqqm.getByTestId('bound-min'), '45', page)
    await enter(qqqm.getByTestId('bound-max'), '55', page)
    await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
    await expect(card(page).getByTestId('card-problem')).toHaveCount(0)

    await openPanel(page, 'exp')
    await expect(page.getByTestId('explore-bounds-note')).toContainText('탐색은 종목별 상하한을 적용하지 않습니다')
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('explore-result')).toBeVisible()
    await expect(page.getByTestId('explore-error')).toHaveCount(0)
    // Every candidate has a full-period value: none was refused (a refusal shows as 없음 in the first cell).
    await expect(page.getByTestId('explore-row').first().locator('dl > div').first()).not.toContainText('없음')

    await page.getByTestId('explore-mode').getByRole('radio', { name: 'walk-forward' }).check()
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('walk-result')).toBeVisible()
    await expect(page.getByTestId('walk-rows').getByTestId('walk-row')).toHaveCount(9)
    await expect(page.getByTestId('walk-summary')).toContainText('누적 수익')
    // The baseline column is a number in every fold, not 없음.
    await expect(page.getByTestId('walk-row').first().locator('dl > div').nth(3)).not.toContainText('없음')
  })

  test('exploring under korea runs and the time is on screen', async ({ page }, testInfo) => {
    test.setTimeout(180_000)
    await open(page)
    await openPanel(page, 'cond')
    await page.getByTestId('tax-mode').selectOption('korea')
    await expect(page.getByTestId('tax-estimate')).toBeVisible({ timeout: 20_000 })
    await openPanel(page, 'exp')
    await expect(page.getByTestId('explore-korea-note')).toBeVisible()
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('explore-result')).toBeVisible({ timeout: 150_000 })
    const elapsed = (await page.getByTestId('explore-elapsed').textContent()) ?? ''
    await testInfo.attach('korea-exploration-time', { body: `fixture, korea: ${elapsed}`, contentType: 'text/plain' })
    await expect(page.getByTestId('explore-row').first().locator('dl > div').first()).not.toContainText('없음')
  })
})

test.describe('touch targets of the M3 controls on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the new selects, the limits editor and its inputs are 44px', async ({ page }) => {
    await open(page)
    await openPanel(page, 'cond')
    await page.getByTestId('tax-mode').selectOption('korea')
    await expect(page.getByTestId('korea-fields')).toBeVisible()
    await openPanel(page, 'comp')
    await card(page).getByTestId('bounds-editor').locator('summary').click()
    await openPanel(page, 'cond')
    const small = async (selector: string): Promise<string[]> =>
      page.evaluate((sel) => {
        const out: string[] = []
        for (const el of document.querySelectorAll(sel)) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          if (rect.height < 43.5) out.push(`${el.tagName.toLowerCase()} ${Math.round(rect.width)}x${Math.round(rect.height)}`)
        }
        return out
      }, selector)
    expect(await small('[data-testid="tax-mode"], [data-testid="contribution-policy"], [data-testid="korea-fields"] .field__box')).toEqual([])
    await openPanel(page, 'comp')
    expect(await small('[data-testid="bounds-editor"] summary, [data-testid="bounds-editor"] .field__box')).toEqual([])
  })
})
