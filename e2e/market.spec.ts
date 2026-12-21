// The 시장 tab on the synthetic market fixture (e2e/fixtures/write-fixture.mjs): it opens from the address, draws the 시장 요약 and one row
// per market asset with its own currency and 기준일, explains an absent file, and never scrolls sideways. Explanations open from a "?".

import { expect, test } from './fixtures'
import { fifteenAssets } from './fixtures/fifteen-assets'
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
  await expect(page.getByTestId('market-flag-USDKRW')).toContainText('확인 필요')
  await expect(page.getByTestId('market-flag-USDKRW')).not.toContainText('하루 변동이 상한') // the reason is behind its "?"
  await page.getByRole('button', { name: '원/달러 확인 필요 사유 설명' }).click()
  await expect(page.getByRole('dialog', { name: '원/달러 확인 필요 사유' })).toContainText('하루 변동이 상한')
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
  // The table opens high to low on the summary's period (1M), not in the config order.
  await expect(page.getByTestId('market-sort-change1m').locator('xpath=..')).toHaveAttribute('aria-sort', 'descending')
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
  expect(await order()).toEqual(['SP500', 'KOSPI', 'NDX', 'UST10Y', 'USDKRW']) // the config order of the fixture
  await expect(page.getByTestId('market-table-order')).toHaveText('설정 순서')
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

// ---------------------------------------------------------------------------------------------------------------- 시장 요약

const summaryRows = (page: import('@playwright/test').Page) => page.locator('[data-testid^="market-summary-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.slice('market-summary-row-'.length)))
const tableRows = (page: import('@playwright/test').Page) => page.locator('[data-testid^="market-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.slice('market-row-'.length)))

test.describe('the 시장 요약', () => {
  test('sits above the table, opens on 1M and shows prices apart from the 금리 자산', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const summary = page.getByTestId('market-summary')
    await expect(summary).toBeVisible()
    expect((await summary.boundingBox())!.y).toBeLessThan((await page.getByTestId('market-table').boundingBox())!.y)
    await expect(page.getByTestId('market-period-1M')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('market-summary-block-price')).toContainText('가격 · 1M 높은 순')
    await expect(page.getByTestId('market-summary-block-rate')).toContainText('금리 · 1M 높은 순')
    expect(await page.getByTestId('market-summary-block-rate').locator('[data-testid^="market-summary-row-"]').count()).toBe(1)
    await expect(page.getByTestId('market-summary-row-UST10Y')).toContainText('bp')
  })

  test('writes each asset\'s number as the table does, for every period', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    for (const label of ['1D', '1W', '1M', '3M', 'YTD', '1Y']) {
      await page.getByTestId(`market-period-${label}`).click()
      for (const id of await tableRows(page)) {
        const inSummary = (await page.getByTestId(`market-summary-value-${id}`).textContent())!.trim()
        const inTable = (await page.getByTestId(`market-row-${id}`).locator(`td[data-label="${label}"]`).textContent())!.trim()
        expect(inSummary, `${id} ${label}`).toBe(inTable)
      }
    }
  })

  test('a period chip sorts the table on that period; a column header then sorts the table alone', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('market-period-YTD').click()
    await expect(page.getByTestId('market-period-YTD')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('market-summary-block-price')).toContainText('가격 · YTD 높은 순')
    await expect(page.getByTestId('market-sort-ytd').locator('xpath=..')).toHaveAttribute('aria-sort', 'descending')
    await expect(page.getByTestId('market-table-order')).toHaveText('YTD 높은 순')
    // The summary's price order is the table's price order.
    const priceRows = (await summaryRows(page)).filter((id) => id !== 'UST10Y')
    expect((await tableRows(page)).filter((id) => id !== 'UST10Y')).toEqual(priceRows)
    // A header press changes the table only: the chip stays where it was.
    await page.getByTestId('market-sort-change3m').click()
    await expect(page.getByTestId('market-table-order')).toHaveText('3M 높은 순')
    await expect(page.getByTestId('market-period-YTD')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('market-summary-block-price')).toContainText('가격 · YTD 높은 순')
    // The arrow keys move the chip.
    await page.getByTestId('market-period-YTD').focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('market-period-1Y')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('market-period-1Y')).toBeFocused()
  })

  test('marks a row that failed a check without colour, shows a 금리 자산 in grey bp, and leaves a short series\' 52주 위치 blank', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const ndx = page.getByTestId('market-summary-row-NDX')
    await expect(ndx).toHaveAttribute('data-look', 'review')
    await expect(ndx.getByTestId('market-summary-flag-NDX')).toHaveText('확인 필요')
    const krw = page.getByTestId('market-summary-row-USDKRW') // failed a check but keeps its numbers
    await expect(krw).toHaveAttribute('data-look', 'review')
    await expect(krw.getByTestId('market-summary-value-USDKRW')).not.toHaveClass(/tone-(up|down)/)
    await expect(page.getByTestId('market-summary-row-UST10Y')).toHaveAttribute('data-look', 'rate')
    await expect(page.getByTestId('market-summary-row-SP500').locator('[data-position]')).toHaveAttribute('data-position', 'none') // three closes: no 52-week range
    await expect(page.getByTestId('market-summary-row-KOSPI').locator('[data-position]')).not.toHaveAttribute('data-position', 'none')
  })

  test('the table draws a 금리 자산 and a row that failed a check in the colour the summary draws them, and a sound price in its sign', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const color = (locator: import('@playwright/test').Locator) => locator.evaluate((el) => getComputedStyle(el).color)
    const tableChanges = (id: string) => page.getByTestId(`market-row-${id}`).locator('td[data-label] > .mkt__chg')
    for (const [id, look] of [['UST10Y', 'rate'], ['USDKRW', 'review']] as const) {
      const summaryColor = await color(page.getByTestId(`market-summary-value-${id}`))
      const cells = tableChanges(id)
      expect(await cells.count(), id).toBeGreaterThan(0)
      for (const cell of await cells.all()) {
        await expect(cell).toHaveAttribute('data-look', look)
        await expect(cell).not.toHaveClass(/tone-/)
        expect(await color(cell), id).toBe(summaryColor)
      }
    }
    // A sound price keeps the colour of its sign: S&P500 fell on 1D (−1.22%), drawn apart from the neutral ink of a 금리 자산.
    const sp1d = page.getByTestId('market-row-SP500').locator('td[data-label="1D"] > .mkt__chg')
    await expect(sp1d).toHaveText('−1.22%')
    await expect(sp1d).toHaveClass(/tone-down/)
    expect(await color(sp1d)).not.toBe(await color(page.getByTestId('market-summary-value-UST10Y')))
  })

  test('a price that did not change is the same flat colour in the summary and the table, and not the neutral ink of a 금리 자산', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
    const assets = fifteenAssets()
    const base = assets.find((a) => a.id === 'SP500')!
    // A price that has not moved in the whole span: every period change is 0.
    const still = { ...base, id: 'STILL', name: '변화 없는 자산', levels: base.dates.map(() => 100) }
    await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: [still, ...assets] } }))
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const color = (locator: import('@playwright/test').Locator) => locator.evaluate((el) => getComputedStyle(el).color)
    const summaryValue = page.getByTestId('market-summary-value-STILL')
    await expect(summaryValue).toHaveText('0.00%')
    await expect(summaryValue).toHaveClass(/tone-flat/)
    const flat = await color(summaryValue)
    const cells = page.getByTestId('market-row-STILL').locator('td[data-label] > .mkt__chg')
    expect(await cells.count()).toBeGreaterThan(0)
    for (const cell of await cells.all()) {
      await expect(cell).toHaveText('0.00%')
      expect(await color(cell)).toBe(flat)
    }
    expect(flat).not.toBe(await color(page.getByTestId('market-summary-value-UST10Y')))
  })

  for (const width of [402, 1440]) test(`a value that is missing is drawn in the colour of its row: a price faded alike in the summary and the table, a 금리 자산 and a 확인 필요 row in their own ink (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
    const assets = fifteenAssets()
    const base = assets.find((a) => a.id === 'SP500')!
    // Three closes: every period but 1D has no value, so its cells are dashes. One price, one 금리 자산, one price that failed a check.
    const short = (id: string, kind: 'price' | 'rate', check?: object) => ({ ...base, id, name: id, kind, group: kind === 'rate' ? '금리' : '지수', dates: base.dates.slice(-3), levels: [100, 101, 102], ...(check ? { check } : {}) })
    const flagged = { state: 'needsReview', reasons: ['capture'], ran: ['source'] }
    const withShort = [short('DASHP', 'price'), short('DASHR', 'rate'), short('DASHV', 'price', flagged), { ...base, id: 'REVV', name: 'REVV', check: flagged }, ...assets]
    await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: withShort } }))
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const color = (locator: import('@playwright/test').Locator) => locator.evaluate((el) => getComputedStyle(el).color)
    // The ink a token resolves to in the theme the page is in, measured on a probe, so the test does not copy a colour value.
    const token = (name: string) => page.evaluate((n) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${n})`
      document.body.append(probe)
      const resolved = getComputedStyle(probe).color
      probe.remove()
      return resolved
    }, name)
    const cell = (id: string, label: string) => page.getByTestId(`market-row-${id}`).locator(`td[data-label="${label}"] > .mkt__chg`)
    for (const [id, ink] of [['DASHP', '--ink-3'], ['DASHR', '--ink'], ['DASHV', '--ink-2']] as const) {
      const summary = page.getByTestId(`market-summary-value-${id}`)
      await expect(summary, id).toHaveText('—')
      for (const label of ['1W', '1M', '3M', 'YTD', '1Y']) {
        await expect(cell(id, label), `${id} ${label}`).toHaveText('—')
        expect(await color(cell(id, label)), `${id} ${label}`).toBe(await token(ink))
      }
      expect(await color(summary), id).toBe(await token(ink))
    }
    // A dash is not the colour of a real 0 change (the flat of a price that did not move).
    expect(await color(page.getByTestId('market-summary-value-DASHP'))).not.toBe(await token('--flat'))
    // The numbers of a 금리 자산 (UST10Y) and a failed check (REVV) keep their ink, with a value to show.
    expect(await color(page.getByTestId('market-summary-value-UST10Y'))).toBe(await token('--ink'))
    expect(await color(cell('UST10Y', '1M'))).toBe(await token('--ink'))
    expect(await color(page.getByTestId('market-summary-value-REVV'))).toBe(await token('--ink-2'))
    expect(await color(cell('REVV', '1M'))).toBe(await token('--ink-2'))
    await expect(cell('REVV', '1M')).not.toHaveText('—')
  })

  test('names the 기준일 and how many assets are on another date; the count by date is behind the "?"', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const line = page.getByTestId('market-summary-asof')
    await expect(line).toContainText('기준일 2025-03-04 · 다른 날짜')
    await expect(line).not.toContainText('2025-02-28: ')
    await line.getByRole('button', { name: '기준일 설명' }).click()
    await expect(page.getByRole('dialog', { name: '기준일' })).toContainText('2025-02-28: 1개')
  })
})

// ---------------------------------------------------------------------------------------------------------------- "?" help

test.describe('the "?" explanations', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  const priceTip = (page: import('@playwright/test').Page) => page.getByRole('button', { name: '가격 기준 변화 설명' })

  test('stay hidden until pressed, then open beside the "?" and close with Escape, giving the focus back', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(priceTip(page)).toHaveAttribute('aria-expanded', 'false')
    await priceTip(page).click()
    const dialog = page.getByRole('dialog', { name: '가격 기준 변화' })
    await expect(dialog).toContainText('분배금을 더하지 않은 종가')
    await expect(dialog).toContainText('막대 길이는')
    await expect(priceTip(page)).toHaveAttribute('aria-expanded', 'true')
    const popover = (await dialog.boundingBox())!
    const mark = (await priceTip(page).boundingBox())!
    expect(popover.y).toBeGreaterThan(mark.y) // below the "?", a popover and not a sheet
    expect(popover.y).toBeLessThan(mark.y + 60)
    expect(popover.x + popover.width).toBeLessThanOrEqual(1440)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(priceTip(page)).toBeFocused()
  })

  test('one is open at a time, a press outside closes it, and the 닫기 button closes it', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await priceTip(page).click()
    await page.getByRole('button', { name: '금리 변화 설명' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(page.getByRole('dialog', { name: '금리 변화' })).toContainText('회색')
    await page.getByRole('heading', { name: '시장', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await priceTip(page).click()
    await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(priceTip(page)).toBeFocused()
  })

  test('a "?" in a table row does not open that row\'s chart, and Escape closes it before an open chart', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '나스닥100 확인 필요 사유 설명' }).click()
    await expect(page.getByRole('dialog', { name: '나스닥100 확인 필요 사유' })).toContainText('원천 파일이 없음')
    await expect(page.getByTestId('market-detail')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByTestId('market-row-KOSPI').click()
    await expect(page.getByTestId('market-detail')).toBeVisible()
    await priceTip(page).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('market-detail')).toBeVisible() // the chart waited for its own Escape
  })

  test('the table\'s "?" holds the caption, and the heading says the order', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('market-table-order')).toHaveText('1M 높은 순')
    await page.getByRole('button', { name: '자산별 표 설명' }).click()
    await expect(page.getByRole('dialog', { name: '자산별 표' })).toContainText('열 머리를 누르면')
  })
})

test.describe('the "?" on a phone', () => {
  test.use({ viewport: { width: 402, height: 874 } })

  test('opens as a sheet from the bottom edge with a 닫기 button, over the tab bar, and a press outside closes it', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '가격 기준 변화 설명' }).click()
    const dialog = page.getByRole('dialog', { name: '가격 기준 변화' })
    await expect(dialog).toBeVisible()
    const box = (await dialog.boundingBox())!
    expect(box.x).toBe(0)
    expect(box.width).toBe(402)
    expect(Math.round(box.y + box.height)).toBe(874) // flush with the bottom edge
    const nav = (await page.getByTestId('nav').boundingBox())!
    expect(box.y).toBeLessThan(nav.y) // it covers the tab bar
    // The 닫기 button is the thumb-size one.
    expect((await dialog.getByRole('button', { name: '닫기' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await overflowOffenders(page)).toEqual([])
    await page.mouse.click(200, 60) // the dimmed area above the sheet
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('the mark is 16px and takes the press in a 44px area', async ({ page }) => {
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    const tip = page.getByRole('button', { name: '가격 기준 변화 설명' })
    await tip.scrollIntoViewIfNeeded() // the 빅테크 · 버크셔 quotes stand above the summary
    const box = (await tip.boundingBox())!
    expect(box.width).toBe(16)
    // 12px beyond the mark, on its side, still opens it (the 44px area reaches 14px).
    await page.mouse.click(box.x + box.width + 12, box.y + 8)
    await expect(page.getByRole('dialog', { name: '가격 기준 변화' })).toBeVisible()
  })
})

// ---------------------------------------------------------------------------------------------------------------- fifteen assets

test.describe('fifteen assets on a phone', () => {
  test.use({ viewport: { width: 402, height: 874 } })

  test('the 빅테크 · 버크셔 quotes come first, and the whole 시장 요약 still fits in one screen above the tab bar', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z')) // the file is one day old: no stale-data banner above the summary
    await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: fifteenAssets() } }))
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-testid^="market-summary-row-"]')).toHaveCount(15)
    const box = (await page.getByTestId('market-summary').boundingBox())!
    const nav = (await page.getByTestId('nav').boundingBox())!
    expect((await page.getByTestId('market-quotes').boundingBox())!.y).toBeLessThan(box.y)
    expect(box.height).toBeLessThan(nav.y - 8)
    expect(await overflowOffenders(page)).toEqual([])
  })
})

for (const width of [320, 390, 768, 820, 1023, 1024, 1440, 1920]) {
  test(`every "?" opens inside the screen at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    for (const name of ['가격 기준 변화 설명', '금리 변화 설명', '기준일 설명', '자산별 표 설명', '나스닥100 확인 필요 사유 설명']) {
      const tip = page.getByRole('button', { name })
      await tip.scrollIntoViewIfNeeded()
      await tip.click()
      const box = (await page.getByRole('dialog').boundingBox())!
      expect(box.x, name).toBeGreaterThanOrEqual(-0.5)
      expect(box.x + box.width, name).toBeLessThanOrEqual(width + 0.5)
      await page.keyboard.press('Escape')
    }
  })
}

test('the period chips are a thumb-size target on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await page.goto('/#/market')
  await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
  for (const label of ['1D', '1M', '1Y']) expect((await page.getByTestId(`market-period-${label}`).boundingBox())!.height).toBeGreaterThanOrEqual(44)
})

// ---------------------------------------------------------------------------------------------------------------- 빅테크 · 버크셔

test.describe('the 빅테크 · 버크셔 quotes', () => {
  const withStocks = async (page: import('@playwright/test').Page) => {
    await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
    const assets = fifteenAssets()
    const base = assets.find((a) => a.id === 'SP500')!
    // Seven of the eight: BRK.B is left out, as in a file made before the config had it.
    const stocks = ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA'].map((id) => ({ ...base, id, name: id, group: '미국 주식' }))
    await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: [...assets, ...stocks] } }))
    await page.goto('/#/market')
    await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
  }

  for (const width of [320, 390, 768, 1024, 1440]) {
    test(`lists eight with no sideways overflow at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await withStocks(page)
      await expect(page.locator('[data-testid^="market-quote-"][data-status]')).toHaveCount(8)
      await expect(page.getByTestId('market-quote-BRKB')).toContainText('자료 없음')
      expect(await overflowOffenders(page)).toEqual([])
    })
  }

  test('a stock opens its chart from the keyboard, and Escape closes it and returns the focus', async ({ page }) => {
    await withStocks(page)
    const open = page.getByTestId('market-quote-open-NVDA')
    await open.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('market-detail-chart')).toContainText('NVDA 종가')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('market-detail')).toHaveCount(0)
    await expect(open).toBeFocused()
  })
})
