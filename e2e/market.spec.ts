// The 시장 tab on the synthetic market fixture (e2e/fixtures/write-fixture.mjs): it opens from the address, draws one row
// per market asset with its own currency and 기준일, explains an absent file, and never scrolls sideways.

import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

test('opens from #/market between 홈 and 리밸런스 and shows each asset on its own 기준일', async ({ page }) => {
  await page.goto('/#/market')
  await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('tab-market')).toHaveAttribute('aria-current', 'page')
  const labels = await page.getByTestId('nav').locator('.tab__label').allTextContents()
  expect(labels.slice(0, 3)).toEqual(['홈', '시장', '리밸런스'])
  const sp = page.getByTestId('market-row-SP500')
  await expect(sp).toContainText('5,778.15')
  await expect(sp).toContainText('2025-03-04')
  await expect(sp).toContainText('−1.22%') // 5778.15 / 5849.72 - 1
  await expect(sp).toContainText('−1.76%') // 5778.15 / 5881.63 - 1, against the last close of 2024
  const krw = page.getByTestId('market-row-USDKRW')
  await expect(krw).toContainText('2025-02-28')
  await expect(krw).toContainText('KRW')
  await expect(page.getByTestId('market-flag-NDX')).toContainText('확인 필요')
})

test('marks a row that failed a check beside its numbers, and warns that the data is behind', async ({ page }) => {
  await page.goto('/#/market')
  await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
  // 원/달러 failed a check but keeps its numbers, so the badge is beside the price and the reason is on the row.
  const krw = page.getByTestId('market-row-USDKRW')
  await expect(krw.getByTestId('market-badge-USDKRW')).toHaveText('확인 필요')
  await expect(krw).toContainText('1,456.03')
  await expect(page.getByTestId('market-flag-USDKRW')).toContainText('하루 변동이 상한')
  await expect(page.getByTestId('market-row-SP500').getByText('확인 필요')).toHaveCount(0)
  // The fixture's latest 기준일 is in March 2025, long past the limit.
  await expect(page.getByTestId('market-stale')).toContainText('가장 최근 기준일 2025-03-04')
  await expect(page.getByTestId('market-stale')).toContainText('거래일 지남')
})

test('the lab offers only backtest assets: every asset in its search is in manifest.json, none comes from market.json', async ({ page }) => {
  await page.goto('/')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  const manifestIds = await page.evaluate(async () => Object.keys(((await (await fetch('/data/manifest.json')).json()) as { assets: Record<string, unknown> }).assets))
  const marketIds = await page.evaluate(async () => ((await (await fetch('/data/market.json')).json()) as { assets: { id: string }[] }).assets.map((a) => a.id))
  expect(marketIds).toEqual(expect.arrayContaining(['SP500', 'NDX', 'USDKRW']))
  const search = page.getByRole('combobox', { name: '종목 검색' }).first()
  await search.click()
  const tickers = await page.getByRole('listbox', { name: '검색 결과' }).locator('.asset-search__ticker').allTextContents()
  expect(tickers.length).toBeGreaterThan(0)
  for (const ticker of tickers) expect(manifestIds).toContain(ticker)
  for (const id of marketIds) expect(tickers).not.toContain(id)
})

test('says so when market.json is absent', async ({ page }) => {
  await page.route('**/data/market.json', (route) => route.fulfill({ status: 404, body: 'not found' }))
  await page.goto('/#/market')
  await expect(page.getByTestId('market-empty')).toContainText('시장 시계열 파일이 없습니다', { timeout: 20_000 })
})

for (const width of [320, 390, 820, 1024, 1399, 1400, 1440, 1920]) {
  test(`has no sideways overflow at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    expect(await overflowOffenders(page)).toEqual([])
  })
}

for (const width of [320, 390]) {
  test(`the five bottom tabs share one row at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const tops = await Promise.all(['home', 'market', 'rebalance', 'lab', 'log'].map(async (id) => (await page.getByTestId(`tab-${id}`).boundingBox())!.y))
    expect(new Set(tops.map((y) => Math.round(y))).size).toBe(1)
  })
}

test('a column header sorts high to low, then low to high, then back to the config order', async ({ page }) => {
  await page.goto('/#/market')
  await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
  const order = () => page.locator('[data-testid^="market-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.slice('market-row-'.length)))
  const configOrder = await order()
  const button = page.getByTestId('market-sort-ytd')
  await button.click()
  await expect(button.locator('xpath=..')).toHaveAttribute('aria-sort', 'descending')
  const desc = await order()
  await button.click()
  await expect(button.locator('xpath=..')).toHaveAttribute('aria-sort', 'ascending')
  const asc = await order()
  // A 금리 자산 (UST10Y) comes after every price row in both directions: bp and a ratio are not one unit. NDX has no values in the
  // fixture, so it is the last price row in both directions; the other price rows reverse.
  expect(desc.at(-1)).toBe('UST10Y')
  expect(asc.at(-1)).toBe('UST10Y')
  expect(desc.at(-2)).toBe('NDX')
  expect(asc.at(-2)).toBe('NDX')
  expect(asc.slice(0, -2)).toEqual(desc.slice(0, -2).reverse())
  await button.click()
  await expect(button.locator('xpath=..')).toHaveAttribute('aria-sort', 'none')
  expect(await order()).toEqual(configOrder)
})

test('shows the sparkline and says 가격 기준 in the table header', async ({ page }) => {
  await page.goto('/#/market')
  await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('market-row-SP500').locator('svg.mkt__spark')).toBeVisible()
  await expect(page.getByTestId('market-table').locator('caption')).toContainText('가격 기준')
})

test.describe('the detail chart', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  async function openDetail(page: import('@playwright/test').Page, id = 'KOSPI', drawn = true) {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('market-detail')).toHaveCount(0)
    await page.getByTestId(`market-row-${id}`).click()
    const chart = page.getByTestId('market-detail-chart')
    if (drawn) await expect(chart.locator('canvas').first()).toBeVisible({ timeout: 20_000 })
    return chart
  }

  test('a row opens the whole close series as a chart, and 닫기 closes it', async ({ page }) => {
    const chart = await openDetail(page)
    await expect(chart).toContainText('코스피 종가')
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
    await page.getByTestId('market-detail-close').click()
    await expect(page.getByTestId('market-detail')).toHaveCount(0)
  })

  test('the name button opens it from the keyboard, and Escape closes it', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('market-open-SP500').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('market-detail-chart')).toContainText('S&P500 종가')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('market-detail')).toHaveCount(0)
  })

  test('a period shortcut zooms, 「원래대로」 and a double click undo it', async ({ page }) => {
    const chart = await openDetail(page)
    const shortcut = chart.getByRole('radio', { name: '2022' }) // the fixture's closes start in January 2022
    await shortcut.click({ force: true })
    await expect(chart.getByTestId('zoom-reset')).toBeVisible()
    await chart.getByRole('button', { name: /확대 원래대로/ }).click()
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
    await expect(chart.getByRole('radio', { name: '전체' })).toBeChecked()
    await shortcut.click({ force: true })
    await expect(chart.getByTestId('zoom-reset')).toBeVisible()
    await chart.locator('canvas').first().dblclick()
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
  })

  test('shows its own empty message for an asset with no closes', async ({ page }) => {
    const chart = await openDetail(page, 'NDX', false)
    await expect(chart).toContainText('그릴 종가가 모자랍니다')
  })
})

for (const width of [320, 390]) {
  test(`the detail chart opens without sideways overflow at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('market-row-KOSPI').click()
    await expect(page.getByTestId('market-detail-chart').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
    expect(await overflowOffenders(page)).toEqual([])
  })
}
