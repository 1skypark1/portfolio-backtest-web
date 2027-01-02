// The phone's market screen (#160, #185): a period, short lists and a sheet per asset. A phone is an app container narrower than 768.
// Synthetic market fixtures only.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { fifteenAssets } from './fixtures/fifteen-assets'
import { overflowOffenders } from './overflow'
import { overlapOffenders } from './overlap'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

async function open(page: Page): Promise<void> {
  await page.goto('/#/market')
  await expect(page.getByTestId('phone-market-list')).toBeVisible({ timeout: 20_000 })
}

const row = (page: Page, id: string) => page.getByTestId(`phone-market-row-${id}`)
const rowButton = (page: Page, id: string) => row(page, id).getByRole('button')
const sheet = (page: Page) => page.getByTestId('phone-market-sheet')
const price = (page: Page, id: string) => page.getByTestId(`phone-market-price-${id}`)
const change = (page: Page, id: string) => page.getByTestId(`phone-market-change-${id}`)
const period = (page: Page, label: string) => page.getByTestId(`phone-market-sheet-period-${label}`)
const ids = (page: Page, list: string) => page.getByTestId(list).locator('[data-testid^="phone-market-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.slice('phone-market-row-'.length)))

/** The fifteen market assets on their 기준일, seen the day after. */
async function serve(page: Page, extra: object[] = [], assets = fifteenAssets()): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
  await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: [...extra, ...assets] } }))
}

test('lists prices, 금리 and the stocks in that order, ranked by the chosen period, with the 기준일', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('market-table')).toHaveCount(0)
  await expect(page.getByTestId('market-summary-asof')).toContainText('기준일 2025-03-04 · 다른 날짜')
  await expect(page.getByTestId('market-stale')).toContainText('가장 최근 기준일 2025-03-04')
  await expect(page.getByTestId('market-period-1M')).toHaveAttribute('aria-checked', 'true')
  const y = async (testId: string) => (await page.getByTestId(testId).boundingBox())!.y
  expect(await y('phone-market-list')).toBeLessThan(await y('phone-market-rates'))
  expect(await y('phone-market-rates')).toBeLessThan(await y('phone-market-stocks'))
  expect(await ids(page, 'phone-market-stocks')).toEqual(['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'BRKB'])
  await expect(row(page, 'AAPL')).toContainText('자료 없음')
  await page.getByTestId('market-period-1D').click()
  await expect(row(page, 'SP500')).toContainText('−1.22%') // 5778.15 / 5849.72 - 1
})

test('a row is its name over a grey date, then the price and the change, with no small graph', async ({ page }) => {
  await serve(page)
  await open(page)
  await expect(row(page, 'KOSPI').locator('.pmkt__cap')).toHaveText('11월 9일')
  await expect(row(page, 'KOSPI').locator('.pmkt__flags')).toHaveCount(0)
  await expect(row(page, 'SP500').locator('.pmkt__cap')).toHaveCount(0) // on the latest 기준일
  await expect(price(page, 'SP500')).toHaveText(/^\d,\d{3}\.\d{2}$/) // an index takes no currency sign
  await expect(price(page, 'UST10Y')).toHaveText(/^\d\.\d{2}%$/) // a rate is its level
  await expect(change(page, 'SP500')).toHaveClass(/ppill/)
  await expect(page.locator('[data-testid="market"] svg.mkt__spark')).toHaveCount(0)
})

test('a row that failed a check, is on another date or has no data says why; only a failed check loses its sign colour', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'FLAG', name: '걸린 자산', check: { state: 'needsReview', reasons: ['하루 변동이 상한'], ran: ['source'] } }, { ...base, id: 'GONE', name: '빈 자산', dates: [], levels: [], check: { state: 'needsReview', reasons: ['빈 응답'], ran: ['source'] } }])
  await open(page)
  await expect(row(page, 'FLAG').locator('.pmkt__flags')).toContainText('확인 필요')
  await expect(change(page, 'FLAG')).not.toHaveClass(/tone-|ppill--(up|down)/)
  await expect(row(page, 'KOSPI')).toContainText('11월 9일')
  await expect(change(page, 'KOSPI')).toHaveClass(/ppill--(up|down)/)
  await expect(row(page, 'GONE')).toContainText('자료 없음')
  await expect(row(page, 'GONE'), 'a row that opens nothing says the reason itself').toContainText('확인 필요: 빈 응답')
  await expect(change(page, 'GONE')).toHaveCount(0)
  await expect(change(page, 'SP500')).toHaveClass(/ppill--(up|down)/)
  await rowButton(page, 'FLAG').click()
  await expect(sheet(page)).toContainText('확인 필요: 하루 변동이 상한')
})

test('says the period in words, and a price without dividends is a note, not a warning', async ({ page }) => {
  await serve(page)
  await open(page)
  await expect(row(page, 'SCHD').locator('.pmkt__note')).toHaveText('배당 제외')
  await expect(row(page, 'SCHD').locator('.pmkt__flags')).toHaveCount(0)
  await rowButton(page, 'SCHD').click()
  await expect(sheet(page)).toContainText('1개월 · 11월 10일 종가')
  await expect(sheet(page)).not.toContainText('1M')
  await expect(sheet(page).locator('.pmkt__note')).toHaveText('배당 제외')
})

test('금리 is in bp with no sign colour', async ({ page }) => {
  await serve(page)
  await open(page)
  await expect(change(page, 'UST10Y')).toContainText('bp')
  await expect(change(page, 'UST10Y')).not.toHaveClass(/tone-|ppill--(up|down)/)
})

test('a row opens a sheet with the price, the graph and the 52주 최고·최저, and every way out returns to the row', async ({ page }) => {
  await serve(page)
  await open(page)
  const button = rowButton(page, 'KOSPI')
  const ways = [
    () => sheet(page).getByRole('button', { name: '닫기', exact: true }).click(),
    () => page.keyboard.press('Escape'),
    () => page.mouse.click(10, 10),
  ]
  for (const leave of ways) {
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(sheet(page)).toBeVisible()
    await expect(page.getByTestId('market-trend')).toBeVisible({ timeout: 20_000 })
    await expect(sheet(page).locator('.prow').filter({ has: page.getByText('52주 최고', { exact: true }) })).toContainText(/[\d,.]+ · (\d{4}년 )?\d+월 \d+일/)
    await expect(sheet(page).locator('.prow').filter({ hasText: '52주 최저' })).toContainText(/[\d,.]+ · (\d{4}년 )?\d+월 \d+일/)
    await expect(sheet(page)).toContainText('52주 최고 대비')
    await leave()
    await expect(sheet(page)).toBeHidden()
    await expect(button).toBeFocused()
  }
})

test('a stock sheet keeps the change in dollars and both dates, and the dividend note is said', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'AAPL', name: 'AAPL', group: '미국 주식' }])
  await open(page)
  await expect(row(page, 'SCHD')).toContainText('배당 제외')
  await rowButton(page, 'AAPL').click()
  await expect(sheet(page)).toContainText(/[+−]\$[\d,.]+ \([+−][\d.]+%\)/)
  await expect(sheet(page)).toContainText('11-10 (화) 종가 · 11-09 (월) 대비')
})

test('the detail graph has its values on both axes, is read from the keys, and has no zoom, image or table of its own', async ({ page }) => {
  await serve(page)
  await open(page)
  await rowButton(page, 'KOSPI').click()
  const trend = page.getByTestId('market-trend')
  expect(await trend.locator('.trend__values span').count()).toBeGreaterThanOrEqual(3)
  await expect(trend.locator('figcaption span')).toHaveCount(3)
  const scrub = page.getByRole('slider', { name: /종가 그래프에서 날짜 고르기$/ })
  await scrub.focus()
  await page.keyboard.press('End')
  const last = await page.getByTestId('market-trend-reading').textContent()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('market-trend-reading')).not.toHaveText(last!)
  await expect(scrub).toBeFocused()
  await expect(sheet(page).getByRole('button', { name: /PNG|표로 보기|그래프로 보기/ })).toHaveCount(0)
  await expect(sheet(page).getByTestId('zoom-slider-name')).toHaveCount(0)
})

test('at 320 the graph of a price in the hundred thousands keeps all three dates, with dollars on its axis', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  const assets = fifteenAssets().map((a) => (a.id === 'BTC' ? { ...a, levels: a.levels.map((v) => Math.round(v * 1.2)) } : a))
  await serve(page, [], assets)
  await open(page)
  await rowButton(page, 'BTC').click()
  const trend = page.getByTestId('market-trend')
  await expect(trend.locator('figcaption span').filter({ visible: true })).toHaveCount(3)
  const amounts = await trend.locator('.trend__values span').allTextContents()
  expect(amounts.length).toBeGreaterThanOrEqual(3)
  for (const amount of amounts) expect(amount).toMatch(/^\$\d+(\.\d+)?K$/)
})

test('the sheet drives its graph and its change by one period, and keeps the focus on the chosen one', async ({ page }) => {
  await serve(page)
  await open(page)
  const listed = await change(page, 'SP500').textContent()
  await rowButton(page, 'SP500').click()
  await expect(sheet(page).getByRole('radio')).toHaveText(['1개월', '3개월', '올해', '1년', '전체'])
  await expect(period(page, '1M')).toBeChecked()
  const big = sheet(page).locator('.pmkt__since')
  await expect(big).toContainText(`${listed} 1개월`)
  const first = sheet(page).locator('.trend__days span').first()
  const month = await first.textContent()
  await period(page, '1M').focus()
  await page.keyboard.press('ArrowRight')
  await expect(period(page, '3M')).toBeFocused()
  await expect(period(page, '3M')).toBeChecked()
  await expect(first).not.toHaveText(month!)
  await period(page, 'ALL').click()
  // 6000 * (1 + 0.0003 * i + 0.04 sin(…)): the last close of the fixture against its first.
  const { levels } = fifteenAssets().find((a) => a.id === 'SP500')!
  const whole = ((levels.at(-1)! / levels[0]! - 1) * 100).toFixed(2)
  await expect(big).toContainText(`+${whole}% 전체`)
  await expect(period(page, 'ALL')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(rowButton(page, 'SP500')).toBeFocused()
})

test('a period the sheet has is carried from the list; one it lacks opens on a month', async ({ page }) => {
  await serve(page)
  await open(page)
  for (const [listed, shown] of [['1Y', '1Y'], ['1D', '1M']] as const) {
    await page.getByTestId(`market-period-${listed}`).click()
    await rowButton(page, 'SP500').click()
    await expect(period(page, shown)).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
  }
})

test('the price on a sheet has its unit: dollars, percent or won, and none for an index', async ({ page }) => {
  await serve(page)
  await open(page)
  for (const [id, text] of [['SCHD', /^\$[\d,.]+$/], ['UST10Y', /^[\d.]+%$/], ['USDKRW', /^[\d,.]+원$/], ['SP500', /^[\d,.]+$/]] as const) {
    await rowButton(page, id).click()
    await expect(sheet(page).locator('.pbig__value')).toHaveText(text)
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
  }
})

test('a file name in a check reason is never shown', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'GONE', name: '빈 자산', dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음: yahoo/NDX.parquet'], ran: ['source'] } }])
  await open(page)
  await expect(row(page, 'GONE')).toContainText('확인 필요: 원천 파일이 없음')
  await expect(page.getByTestId('market')).not.toContainText('parquet')
})

test('a date in the year of the 기준일 is written without its year', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  // The low is this March's, the high this June's: both in the year of the 기준일.
  const levels = base.dates.map((day) => (day === '2026-03-02' ? 50 : day === '2026-06-01' ? 900 : 100))
  await serve(page, [{ ...base, id: 'DIP', name: '작년 저점', levels }])
  await open(page)
  await rowButton(page, 'DIP').click()
  const fact = (label: string) => sheet(page).locator('.prow').filter({ has: page.getByText(label, { exact: true }) })
  await expect(fact('52주 최저')).toContainText('50.00 · 3월 2일')
  await expect(fact('52주 최고')).toContainText('900.00 · 6월 1일')
  await expect(fact('전고점 대비')).toContainText('(6월 1일)')
})

test("last year's low is written with its year, and a previous close of last year too", async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  const levels = base.dates.map((day) => (day === '2025-12-01' ? 50 : 100))
  const dates = ['2025-12-31', '2026-01-02']
  await serve(page, [{ ...base, id: 'DIP', name: '작년 저점', levels }, { ...base, id: 'AAPL', name: 'AAPL', group: '미국 주식', currency: 'USD', dates, levels: [10, 11] }])
  await open(page)
  await rowButton(page, 'DIP').click()
  await expect(sheet(page).locator('.prow').filter({ hasText: '52주 최저' })).toContainText('50.00 · 2025년 12월 1일')
  await page.keyboard.press('Escape')
  await rowButton(page, 'AAPL').click()
  await expect(sheet(page)).toContainText('2025-12-31 (수) 대비')
})

test('a period longer than the history says so under the change it cannot give', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'NEW', name: '새 자산', dates: base.dates.slice(-10), levels: base.levels.slice(-10) }])
  await open(page)
  await rowButton(page, 'NEW').click()
  const note = sheet(page).getByText('자료가 이 기간보다 짧아 있는 만큼 그립니다.')
  await expect(sheet(page).locator('.pmkt__since')).toContainText('— 1개월')
  await expect(note).toBeVisible()
  await period(page, 'ALL').click()
  await expect(note).toHaveCount(0)
})

test('a stock without closes says why', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'AAPL', name: 'AAPL', group: '미국 주식', dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음: yahoo/AAPL.parquet'], ran: ['source'] } }])
  await open(page)
  await expect(row(page, 'AAPL')).toContainText('확인 필요: 원천 파일이 없음')
  await expect(row(page, 'AAPL')).not.toContainText('parquet')
})

test('a file that cannot be read says one sentence, without paths, field names or codes', async ({ page }) => {
  await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 2 } }))
  await page.goto('/#/market')
  await expect(page.getByTestId('market-unreadable')).toHaveText('시장 시계열 파일을 읽지 못했습니다.', { timeout: 20_000 })
})

test('the dividend note stands in the sheet of every stock and ETF, and of nothing else', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'TSLA', name: 'TSLA', group: '미국 주식', currency: 'USD' }])
  await open(page)
  for (const [id, notes] of [['TSLA', 1], ['SCHD', 1], ['SP500', 0]] as const) {
    await rowButton(page, id).click()
    await expect(sheet(page).getByText('배당 제외', { exact: true })).toHaveCount(notes)
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
  }
})

test('a period row too wide for its line takes a second one, so no choice is cut', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  await serve(page)
  await open(page)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await page.getByTestId('market-period-1Y').click()
  await rowButton(page, 'SP500').click()
  await expect(period(page, '1Y')).toBeChecked()
  const inside = () => period(page, '1Y').evaluate((button) => {
    const [a, b] = [button.getBoundingClientRect(), button.parentElement!.getBoundingClientRect()]
    const row = button.parentElement!
    const tops = new Set([...row.children].map((c) => Math.round(c.getBoundingClientRect().top)))
    return tops.size > 1 && row.scrollWidth <= row.clientWidth && a.left >= b.left - 1 && a.right <= b.right + 1
  })
  await expect.poll(inside).toBe(true)
})

test('the period chips keep one tab stop and the arrows move the choice', async ({ page }) => {
  await open(page)
  await page.getByTestId('market-period-1M').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('market-period-3M')).toBeFocused()
  await expect(page.getByTestId('market-period-3M')).toBeChecked()
})

test('the explanations are behind "?", which gives the focus back', async ({ page }) => {
  await open(page)
  for (const name of ['기준일과 가격 기준', '금리 변화', '빅테크 · 버크셔']) {
    const tip = page.getByRole('button', { name: `${name} 설명` })
    await tip.click()
    await expect(page.getByRole('dialog', { name })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(tip).toBeFocused()
  }
})

test('a change that cannot be formed is a dash in the ink of its row: faded for a price, neutral for 금리, muted when in doubt', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  const short = (id: string, kind: 'price' | 'rate', state = 'ok') => ({ ...base, id, name: id, kind, group: kind === 'rate' ? '금리' : '지수', dates: base.dates.slice(-3), levels: [100, 101, 102], check: { state, reasons: [], ran: ['source'] } })
  await serve(page, [short('DASHP', 'price'), short('DASHR', 'rate'), short('DASHV', 'price', 'needsReview')])
  await open(page)
  for (const [id, look] of [['DASHP', 'look-none'], ['DASHR', 'look-rate'], ['DASHV', 'look-review']] as const) {
    await expect(change(page, id)).toHaveText('—')
    await expect(change(page, id)).toHaveClass(new RegExp(look))
    await expect(change(page, id)).toHaveClass(/ppill--flat/)
  }
})

test('says in one line that the last scheduled update failed, until newer data is there (#175)', async ({ page }) => {
  await serve(page)
  let finishedAt = '2026-11-10T23:01:10Z'
  await page.route('**/data/update-status.json', (route) => route.fulfill({ json: { ok: false, finishedAt } }))
  const line = page.getByTestId('market-update-failed')
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/#/market')
    await page.reload()
    await expect(line).toContainText('데이터 업데이트가 실패했습니다(11/11 08:01). 이전 데이터입니다.')
    expect(await overflowOffenders(page), `${width}`).toEqual([])
  }
  // A run by hand after the failure has made the file that is shown.
  finishedAt = '2026-11-10T22:59:00Z'
  const read = page.waitForResponse('**/data/update-status.json')
  await page.reload()
  await read
  await expect(page.getByTestId('market-table')).toBeVisible()
  await expect(line).toHaveCount(0)
})

test('says so when market.json is absent', async ({ page }) => {
  await page.route('**/data/market.json', (route) => route.fulfill({ status: 404, body: 'not found' }))
  await page.goto('/#/market')
  await expect(page.getByTestId('market-empty')).toContainText('시장 시계열 파일이 없습니다', { timeout: 20_000 })
  await expect(page.getByTestId('market-empty')).not.toContainText(/market\.json|update_data/)
})

/** Long names, a large won price, stale and unchecked rows. */
function awkward(): object[] {
  const base = fifteenAssets().find((a) => a.id === 'KOSPI')!
  return [
    { ...base, id: 'LONG', name: '대한민국 초장기 국채와 금 혼합 상장지수 펀드 합성 환헤지', levels: base.levels.map((v) => v * 41_000) },
    { ...base, id: 'AAPL', name: 'AAPL', group: '미국 주식', currency: 'USD', dates: base.dates.slice(0, -12), levels: base.levels.slice(0, -12), check: { state: 'needsReview', reasons: ['하루 변동이 상한'], ran: ['source'] } },
    { ...base, id: 'GONE', name: '빈 자산', dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음: yahoo/GONE.parquet'], ran: ['source'] } },
  ]
}

/** How many of the choices stand on each line, from the top. */
const perLine = (choices: Locator): Promise<number[]> =>
  choices.evaluateAll((els) => {
    const lines = new Map<number, number>()
    for (const el of els) {
      const top = Math.round(el.getBoundingClientRect().top)
      lines.set(top, (lines.get(top) ?? 0) + 1)
    }
    return [...lines].sort((a, b) => a[0] - b[0]).map(([, count]) => count)
  })

for (const width of [320, 390, 430]) {
  for (const size of ['100%', '200%']) {
    test(`at ${width} with ${size} text no word of a row or of the sheet sits on another or is cut`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await serve(page, awkward())
      await open(page)
      await page.addStyleTag({ content: `html { font-size: ${size} }` })
      await page.getByTestId('market-period-1Y').click()
      await expect(row(page, 'AAPL')).toContainText('거래일 지남')
      expect(await overlapOffenders(page, '[data-testid="market"] .prow')).toEqual([])
      // A choice never breaks: the row of them takes two lines instead, three and three.
      const lines = await page.getByRole('radio').evaluateAll((els) => els.map((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getClientRects().length
      }))
      expect(lines).toEqual([1, 1, 1, 1, 1, 1])
      expect(await perLine(page.getByTestId('market').getByRole('radio'))).toEqual(size === '200%' ? [3, 3] : [6])
      expect(await overflowOffenders(page)).toEqual([])
      await rowButton(page, 'LONG').click()
      await expect(page.getByTestId('market-trend')).toBeVisible({ timeout: 20_000 })
      expect(await perLine(page.getByTestId('phone-market-sheet').getByRole('radio'))).toEqual(size === '200%' ? [3, 2] : [5])
      // The whole sheet, head and all, in a window tall enough that none of it is scrolled away.
      await page.setViewportSize({ width, height: 3600 })
      expect(await overlapOffenders(page, '[data-testid="phone-market-sheet"] .settings__in')).toEqual([])
    })
  }
}

for (const width of [320, 390, 402]) {
  test(`fits ${width} with 44px targets, the sheet too`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await serve(page)
    await open(page)
    expect(await overflowOffenders(page)).toEqual([])
    const small = () => page.locator('[data-testid="market"] button:visible:not([class*="tip"])').evaluateAll((els) => els.map((el) => ({ name: el.textContent, box: el.getBoundingClientRect() })).filter((e) => e.box.height < 44 || e.box.width < 44).map((e) => `${e.name} ${e.box.width}x${e.box.height}`))
    expect(await small()).toEqual([])
    await rowButton(page, 'BTC').click()
    await expect(page.getByTestId('market-trend')).toBeVisible({ timeout: 20_000 })
    expect(await overflowOffenders(page)).toEqual([])
    expect(await small()).toEqual([])
  })
}

test('a sheet closed because its asset left the data does not open by itself when the asset is back', async ({ page }) => {
  let reads = 0
  await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
  await page.route('**/data/market.json', (route) => {
    reads += 1
    const assets = fifteenAssets().filter((asset) => reads !== 2 || asset.id !== 'KOSPI')
    return route.fulfill({ json: { schemaVersion: 1, generatedAt: `2026-11-10T23:0${reads}:00+00:00`, staleAfterTradingDays: 3, assets } })
  })
  const comeBack = () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
  await open(page)
  await rowButton(page, 'KOSPI').click()
  await expect(sheet(page)).toBeVisible()
  await comeBack()
  await expect(row(page, 'KOSPI')).toHaveCount(0)
  await expect(sheet(page)).toBeHidden()
  await page.clock.setFixedTime(new Date('2026-11-11T03:02:00Z')) // a return within a minute of the last read reads nothing
  await comeBack()
  await expect(row(page, 'KOSPI')).toBeVisible()
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)))
  await expect(sheet(page)).toBeHidden()
})

test('a sheet opened again right after it closed stays open', async ({ page }) => {
  await serve(page)
  await open(page)
  await rowButton(page, 'SP500').click()
  await expect(sheet(page)).toBeVisible()
  // The dialog reports its close in a later task; the second sheet opens before that, as a quick second tap would.
  const closedFirst = await page.evaluate(async () => {
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="phone-market-sheet"]')!
    dialog.querySelector<HTMLElement>('.settings__close')!.click()
    for (let i = 0; i < 50 && dialog.open; i += 1) await Promise.resolve()
    const closed = !dialog.open
    document.querySelector<HTMLElement>('[data-testid="phone-market-row-KOSPI"] button')!.click()
    return closed
  })
  expect(closedFirst, 'the first sheet had closed before the second tap').toBe(true)
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)))
  await expect(sheet(page)).toBeVisible()
  await expect(sheet(page)).toContainText('코스피')
})
