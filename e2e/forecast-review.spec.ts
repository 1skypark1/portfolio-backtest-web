// What the review of the whole forecast spec (#127) found on the screen: states that never ended, the error of a scenario's
// probability, the estimates and the dividends that were not named, and the sentences said twice. Synthetic data only.

import { expect, test, goTab } from './fixtures'
import type { Page } from '@playwright/test'
import { overflowOffenders } from './overflow'

async function openForecast(page: Page): Promise<void> {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await goTab(page, 'forecast')
  await expect(page.getByTestId('forecast')).toBeVisible()
}

async function type(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId)
  await field.fill(value)
  await field.press('Tab')
}

async function fillPlan(page: Page): Promise<void> {
  await type(page, 'fc-current-age', '35')
  await type(page, 'fc-retirement-age', '55')
  await type(page, 'fc-asset-a1-amount', '123456789')
  await type(page, 'fc-income-i1-amount', '7654321')
  await type(page, 'fc-expense-e1-amount', '3333333')
  await page.getByTestId('fc-asset-a1-portfolio').selectOption({ index: 1 })
}

const PORTFOLIO = { kind: 'portfolio', weights: { SPY: 100 }, rebalance: { kind: 'none' } }

// The project has no @types/node, so declare the one thing used here (as playwright.config.ts does).
declare const Buffer: { from(text: string): never }

/** A made-up saved plan, complete, with whatever the test adds. */
const planFile = (extra: Record<string, unknown> = {}) => ({
  name: 'pbl-life-plan-2026-01-02.json',
  mimeType: 'application/json',
  buffer: Buffer.from(
    JSON.stringify({
      kind: 'life-plan',
      schemaVersion: 1,
      asOf: '2026-01',
      currentAge: 35,
      currentAgeMonths: 0,
      endAge: 95,
      retirementAge: 55,
      inflationPct: 2,
      returnAdjustPct: 0,
      successThresholdPct: 90,
      fiMultiple: 25,
      cash: { amountKrw: 0, annualRatePct: 0 },
      assets: [{ id: 'a1', name: '투자자산', kind: 'investment', amountKrw: 123456789, growth: PORTFOLIO }],
      incomes: [{ id: 'i1', name: '근로소득', kind: 'work', monthlyKrw: 7654321 }],
      expenses: [{ id: 'e1', name: '생활비', monthlyKrw: 3333333 }],
      ...extra,
    }),
  ),
})

const importPlan = (page: Page, file: ReturnType<typeof planFile>) => page.getByTestId('fc-import').setInputFiles(file)
const answered = (page: Page) => expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
const panel = (page: Page) => page.getByTestId('forecast-scenarios')
const times = async (page: Page, words: string) => ((await page.getByTestId('forecast').innerText()).split(words).length - 1)

test('says that the comparison has no retirement ages when the base plan’s search fails', async ({ page }) => {
  // Two waits of up to 60 s each, for a whole search on a slow machine: more than the 30 s a test gets.
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, message: { options?: { retirementSearch?: boolean } }, ...rest: unknown[]) {
      if (message?.options?.retirementSearch && (window as { failSearch?: boolean }).failSearch) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'killed by the test' })))
      else (post as (...args: unknown[]) => void).call(this, message, ...rest)
    } as typeof post
  })
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-earliest')).toContainText('세', { timeout: 60_000 })
  await page.evaluate(() => ((window as { failSearch?: boolean }).failSearch = true))
  await page.getByTestId('fc-add-scenario').click()
  await type(page, 'fc-asset-a1-amount', '1000000')
  await expect(panel(page).getByTestId('forecast-compare-age-main')).toContainText('계산 못함', { timeout: 60_000 })
  await expect(panel(page).getByTestId('forecast-compare-age-lowered')).not.toContainText('찾는 중')
})

test('says to put the base plan right first, and does not say a comparison is being computed', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await answered(page)
  await type(page, 'fc-retirement-age', '')
  await page.getByTestId('fc-add-scenario').click()
  await expect(panel(page).getByTestId('forecast-scenarios-blocked')).toContainText('기본 계획을 먼저 고쳐야')
  await expect(panel(page)).not.toContainText('계산하는 중')
})

test('gives every scenario’s probability its error, and says each warning once', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await page.getByTestId('fc-add-scenario').click()
  await page.getByTestId('fc-add-scenario').click()
  for (const id of ['s1', 's2']) {
    await page.getByTestId(`fc-scenario-${id}-kind`).selectOption('custom')
    await type(page, `fc-scenario-${id}-drop`, '40')
    await type(page, `fc-scenario-${id}-months`, '12')
  }
  await expect(panel(page).getByTestId('forecast-compare').locator('thead th')).toHaveCount(4, { timeout: 60_000 })
  for (const key of ['main', 'lowered']) {
    const cells = panel(page).getByTestId(`forecast-compare-success-${key}`).locator('td')
    for (const i of [0, 1, 2]) await expect(cells.nth(i)).toContainText(/95% 구간 [\d.]+%~[\d.]+%/)
  }
  expect(await times(page, '오르내림을 없앱니다')).toBe(1)
  expect(await times(page, '반드시 온다면')).toBe(1)

  await page.getByTestId('fc-asset-a1-growth').selectOption('fixed')
  await type(page, 'fc-asset-a1-rate', '3')
  await expect(page.getByTestId('forecast-next12-unknown')).toBeVisible()
  expect(await times(page, '위험이 작게 보입니다')).toBe(1)
})

test('puts the reason a scenario failed on its card and names it beside the figures', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await page.getByTestId('fc-add-scenario').click()
  await page.getByTestId('fc-scenario-s1-when').selectOption('age')
  await type(page, 'fc-scenario-s1-age', '20')
  const reason = await page.getByTestId('fc-scenario-s1-failure').innerText({ timeout: 60_000 })
  await expect(panel(page).getByTestId('forecast-scenario-failures')).toContainText('시나리오 카드에 있습니다')
  expect(await times(page, reason)).toBe(1)
})

test('says what a plan that never retires does with a crash at retirement', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await page.getByTestId('fc-add-scenario').click()
  await type(page, 'fc-retirement-age', '95')
  const what = panel(page).getByTestId('forecast-scenario-what-s1')
  await expect(what).toContainText('인생 계획이라 성공 확률과 금액에는 이 폭락이 오지 않습니다', { timeout: 60_000 })
  await expect(what).toContainText('은퇴 가능 시점은 은퇴 나이를 옮겨 찾으므로 폭락이 들어갑니다')
})

test('names the estimate, the SPY assumption and the premiums with tax on or off', async ({ page }) => {
  await openForecast(page)
  await expect(page.getByTestId('forecast-spy')).toContainText('2000-02~2026-11')
  await fillPlan(page)
  await answered(page)
  await expect(page.getByTestId('forecast-years').locator('thead')).toContainText('세금(추정)')
  await expect(page.getByTestId('forecast-spy')).toContainText(/연 약 [\d.]+%, 달러/)
  expect(await times(page, '건강보험료는 계산하지')).toBe(1)
  await page.getByTestId('fc-tax').getByText('세금 계산', { exact: true }).click()
  await expect(page.getByTestId('forecast-tax')).toHaveCount(0, { timeout: 30_000 })
  expect(await times(page, '건강보험료는 계산하지')).toBe(1)
})

test('does not show a pension’s uncounted distributions as none', async ({ page }) => {
  await openForecast(page)
  await importPlan(page, planFile({ assets: [{ id: 'a1', name: '연금자산', kind: 'pension', amountKrw: 123456789, growth: PORTFOLIO, accessAge: 55 }] }))
  await answered(page)
  await expect(page.getByTestId('forecast-pension-dividends')).toContainText('연금 안 ETF의 분배는')
  await expect(page.getByTestId('forecast-years')).toContainText('연금 배당 제외')
  await expect(page.getByTestId('forecast-years')).not.toContainText('지출의 0%')
  await expect(page.getByTestId('forecast-next12').locator('tbody tr').first()).toContainText('연금 배당 제외')
})

test('shows the dividends an investment that starts at nothing grows into, beside a pension', async ({ page }) => {
  await openForecast(page)
  await importPlan(
    page,
    planFile({
      assets: [
        { id: 'a1', name: '연금자산', kind: 'pension', amountKrw: 123456789, growth: PORTFOLIO, accessAge: 55 },
        { id: 'a2', name: '투자자산', kind: 'investment', amountKrw: 0, growth: PORTFOLIO },
      ],
    }),
  )
  await answered(page)
  // nothing is held yet, so the next twelve months count nothing; the money left over buys what pays later
  await expect(page.getByTestId('forecast-next12').locator('tbody tr').first()).toContainText('연금 배당 제외')
  const later = page.getByTestId('forecast-year-2029').locator('td').nth(1)
  await expect(later).toContainText('지출의')
  await expect(later).not.toContainText('—')
})

test('says on the results panel which month an older plan is of', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 })
  await openForecast(page)
  await importPlan(page, planFile())
  await page.locator('#fc-key-result').click()
  await answered(page)
  await expect(page.getByTestId('forecast-period')).toContainText('2026-01 말 기준')
  await expect(page.getByTestId('forecast-period')).toBeVisible()
  expect(await overflowOffenders(page)).toEqual([])
})

test('leaves a crash window it cannot read unchosen, and names where it was', async ({ page }) => {
  await openForecast(page)
  await importPlan(page, planFile({ scenarios: [{ id: 's1', name: 'x', changes: { crash: { kind: 'historical', at: 'retirement', episode: 'flood', fx: 'actual' } } }] }))
  await expect(page.getByTestId('forecast-save-unread')).toContainText('scenarios[0].changes.crash.episode')
  await expect(page.getByTestId('fc-scenario-s1-episode')).toHaveValue('')
  await answered(page)
  await expect(panel(page).getByTestId('forecast-scenarios-incomplete')).toBeVisible()
  await page.getByTestId('fc-scenario-s1-episode').selectOption('covid')
  await expect(panel(page).getByTestId('forecast-compare')).toBeVisible({ timeout: 60_000 })
})

test('shows the rate the monthly investment of a file grows by, and lets it be cleared', async ({ page }) => {
  await openForecast(page)
  await importPlan(page, planFile({ monthlyInvestment: { amountKrw: 1000000, growthPct: 3 } }))
  const growth = page.getByTestId('fc-monthly-investment-growth')
  await expect(growth).toHaveValue('3')
  await type(page, 'fc-monthly-investment-growth', '')
  await expect(growth).toHaveValue('')
})

// Measured on the real data at 320px: the first column was about 30px wide and names broke inside a word.
for (const width of [768]) {
  test(`keeps the names and the amounts of two scenarios whole at ${width}px`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width, height: 844 })
    await openForecast(page)
    await fillPlan(page)
    await type(page, 'fc-asset-a1-amount', '999999999999')
    await page.getByTestId('fc-add-scenario').click()
    await page.getByTestId('fc-add-scenario').click()
    // a column name of one long word wraps inside its column instead of widening the table
    await page.getByTestId('fc-scenario-s1-name').fill('은퇴직후금융위기재현시나리오')
    await page.locator('#fc-key-result').click()
    await expect(panel(page)).toHaveAttribute('data-searched', 'true', { timeout: 120_000 })
    const table = panel(page).getByTestId('forecast-compare')
    const narrow = await table.evaluate((el) =>
      [...el.querySelectorAll('th[scope="row"]')].map((th) => {
        // every word of a name is drawn in one piece
        const range = document.createRange()
        const node = th.firstChild!
        const text = node.textContent!
        // a break before "(" is between words, as in "확률 / (−2%p)"
        const broken = [...text.matchAll(/\(\S*|[^\s(]+/g)].filter((word) => {
          range.setStart(node, word.index)
          range.setEnd(node, word.index + word[0].length)
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1
        })
        return { text, broken: broken.map((w) => w[0]), width: th.getBoundingClientRect().width }
      }),
    )
    for (const name of narrow) expect(name.broken, name.text).toEqual([])
    // and no figure is cut in two, as "100." over "0%" was
    const cut = await table.evaluate((el) => {
      const range = document.createRange()
      const walker = document.createTreeWalker(el.querySelector('tbody')!, NodeFilter.SHOW_TEXT)
      const found: string[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of node.textContent!.matchAll(/[\d.,~+−%]{2,}/g)) {
          range.setStart(node, word.index)
          range.setEnd(node, word.index + word[0].length)
          if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) found.push(word[0])
        }
      }
      return found
    })
    expect(cut).toEqual([])
    if (width < 480) for (const name of narrow) expect(name.width, name.text).toBeGreaterThan(width * 0.6)
    const clipped = await table.evaluate((el) => [...el.querySelectorAll('tbody th, td, thead th:not(:first-child)')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent))
    expect(clipped).toEqual([])
    if (width < 480) expect(await table.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(1)
    expect(await overflowOffenders(page)).toEqual([])
    if (width === 320) await panel(page).screenshot({ path: 'test-results/compare-320.png' })
  })
}
