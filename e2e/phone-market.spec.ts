// The phone's market screen (#160): a period, short lists and a sheet per asset. A phone is an app container narrower than 768.
// Synthetic market fixtures only.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { fifteenAssets } from './fixtures/fifteen-assets'
import { overflowOffenders } from './overflow'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

async function open(page: Page): Promise<void> {
  await page.goto('/#/market')
  await expect(page.getByTestId('phone-market-list')).toBeVisible({ timeout: 20_000 })
}

const row = (page: Page, id: string) => page.getByTestId(`phone-market-row-${id}`)
const rowButton = (page: Page, id: string) => row(page, id).getByRole('button')
const sheet = (page: Page) => page.getByTestId('phone-market-sheet')
const graph = (page: Page, id: string) => row(page, id).locator('svg.mkt__spark')
const ids = (page: Page, list: string) => page.getByTestId(list).locator('[data-testid^="phone-market-row-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.slice('phone-market-row-'.length)))

/** The fifteen market assets on their 기준일, seen the day after, plus what a test adds. */
async function serve(page: Page, extra: object[] = []): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
  await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: [...extra, ...fifteenAssets()] } }))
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

test('the small graph covers the chosen period, and one day draws no line', async ({ page }) => {
  await serve(page)
  await open(page)
  const points = async () => (await graph(page, 'SP500').locator('polyline').getAttribute('points'))!.split(' ').length
  await page.getByTestId('market-period-1W').click()
  expect(await points()).toBe(6) // the close a week before 11-10 and the five after it
  await page.getByTestId('market-period-1Y').click()
  expect(await points()).toBeGreaterThan(200)
  await page.getByTestId('market-period-1D').click()
  await expect(graph(page, 'SP500')).toHaveCount(0)
})

test('a row that failed a check, is on another date or has no data says why; only a failed check loses its sign colour', async ({ page }) => {
  const base = fifteenAssets().find((a) => a.id === 'SP500')!
  await serve(page, [{ ...base, id: 'FLAG', name: '걸린 자산', check: { state: 'needsReview', reasons: ['하루 변동이 상한'], ran: ['source'] } }, { ...base, id: 'GONE', name: '빈 자산', dates: [], levels: [], check: { state: 'needsReview', reasons: ['빈 응답'], ran: ['source'] } }])
  await open(page)
  const change = (id: string) => page.getByTestId(`phone-market-change-${id}`)
  await expect(row(page, 'FLAG')).toContainText('확인 필요')
  await expect(change('FLAG')).not.toHaveClass(/tone-/)
  await expect(row(page, 'KOSPI')).toContainText('다른 날짜 11-09')
  await expect(change('KOSPI')).toHaveClass(/tone-(up|down)/)
  await expect(row(page, 'GONE')).toContainText('자료 없음')
  await expect(row(page, 'GONE'), 'a row that opens nothing says the reason itself').toContainText('확인 필요: 빈 응답')
  await expect(change('GONE')).toHaveCount(0)
  await expect(change('SP500')).toHaveClass(/tone-(up|down)/)
  await rowButton(page, 'FLAG').click()
  await expect(sheet(page)).toContainText('확인 필요: 하루 변동이 상한')
})

test('says the period in words, and a price without dividends is a note, not a warning', async ({ page }) => {
  await serve(page)
  await open(page)
  await expect(row(page, 'SCHD').locator('.pmkt__note')).toHaveText('배당 제외')
  await expect(row(page, 'SCHD').locator('.pmkt__flags')).toHaveCount(0)
  await rowButton(page, 'SCHD').click()
  await expect(sheet(page)).toContainText('1개월 · 기준일')
  await expect(sheet(page)).not.toContainText('1M')
  await expect(sheet(page).locator('.pmkt__note')).toHaveText('배당 제외')
})

test('금리 is in bp with no sign colour', async ({ page }) => {
  await serve(page)
  await open(page)
  const change = page.getByTestId('phone-market-change-UST10Y')
  await expect(change).toContainText('bp')
  await expect(change).not.toHaveClass(/tone-/)
})

test('a row opens a sheet with the price, the graph and the 52주 위치, and every way out returns to the row', async ({ page }) => {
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
    await expect(page.getByTestId('market-range-KOSPI')).toBeVisible()
    await expect(sheet(page)).toContainText('52주 고점 대비')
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
  await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
  const assets = fifteenAssets().map((a) => (a.id === 'BTC' ? { ...a, levels: a.levels.map((v) => Math.round(v * 1.2)) } : a))
  await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets } }))
  await open(page)
  await rowButton(page, 'BTC').click()
  const trend = page.getByTestId('market-trend')
  await expect(trend.locator('figcaption span').filter({ visible: true })).toHaveCount(3)
  const amounts = await trend.locator('.trend__values span').allTextContents()
  expect(amounts.length).toBeGreaterThanOrEqual(3)
  for (const amount of amounts) expect(amount).toMatch(/^\$\d+(\.\d+)?K$/)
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
    const change = page.getByTestId(`phone-market-change-${id}`)
    await expect(change).toHaveText('—')
    await expect(change).toHaveClass(new RegExp(look))
    await expect(graph(page, id)).toHaveCount(0)
  }
})

test('says so when market.json is absent', async ({ page }) => {
  await page.route('**/data/market.json', (route) => route.fulfill({ status: 404, body: 'not found' }))
  await page.goto('/#/market')
  await expect(page.getByTestId('market-empty')).toContainText('시장 시계열 파일이 없습니다', { timeout: 20_000 })
})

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
