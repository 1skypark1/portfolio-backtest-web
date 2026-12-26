// The wide screens (768 and up, #189): no tab runs sideways at the named widths, whatever takes a press in a row of
// choices, inputs and buttons is at least 44px high (with a mouse as with a finger), words do not lie on each other or get
// cut, red stays red, and the charts and cards say their values.

import type { Locator, Page } from '@playwright/test'
import { recordCanvasText } from './canvas-text'
import { freshGateway, useGateway } from './fixtures/account/gateway'
import { fifteenAssets } from './fixtures/fifteen-assets'
import { expect, goTab, test } from './fixtures'
import { overflowOffenders } from './overflow'
import { overlapOffenders } from './overlap'

const WIDTHS = [820, 1180, 1280, 1440]
const TABS = ['home', 'market', 'rebalance', 'lab', 'forecast', 'log'] as const

async function open(page: Page, width: number, tab: (typeof TABS)[number]): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await useGateway(page, freshGateway())
  await page.goto('/')
  await goTab(page, tab)
  if (tab === 'lab') await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
  else if (tab === 'forecast') await expect(page.getByTestId('forecast')).toBeVisible({ timeout: 20_000 })
  else await expect(page.getByTestId(tab).first()).toBeVisible()
}

/** Visible controls of a row that are lower than 44px, as words. */
const low = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.btn, select, .field__box, .key, .segmented, .mkt__sort')]
      .filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 43.5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} ${el.getAttribute('data-testid') ?? ''} ${el.getBoundingClientRect().height}`),
  )

for (const width of WIDTHS) {
  for (const tab of TABS) {
    test(`${tab} at ${width} does not run sideways, and its controls are 44px high`, async ({ page }) => {
      await open(page, width, tab)
      await expect.poll(() => overflowOffenders(page)).toEqual([])
      expect(await low(page)).toEqual([])
    })
  }
}

/** The reader's text at 200%, set before the app draws. */
const largeText = (page: Page) => page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('font-size', '200%')))

/** A second portfolio beside the first, and the results where they are a tab of their own. */
async function compareTwo(page: Page, width: number): Promise<void> {
  // The first choice after the label is the blank one; the next is a preset that computes.
  await page.getByTestId('add-portfolio').selectOption({ index: 2 })
  await expect(page.getByTestId('portfolio-card')).toHaveCount(2)
  if (width < 1024) await page.locator('#key-res').click()
  await expect(page.getByRole('combobox', { name: '표시할 포트폴리오' }).first()).toBeAttached({ timeout: 20_000 })
}

for (const width of WIDTHS) {
  test(`the lab's results for two portfolios at ${width} have 44px controls`, async ({ page }) => {
    await open(page, width, 'lab')
    await compareTwo(page, width)
    await expect.poll(() => overflowOffenders(page)).toEqual([])
    expect(await low(page)).toEqual([])
  })
}

/** Fills a plan in the forecast's inputs, so that the stage shows its figures. */
async function fillPlan(page: Page): Promise<void> {
  for (const [id, value] of [['fc-current-age', '35'], ['fc-retirement-age', '55'], ['fc-asset-a1-amount', '123456789'], ['fc-income-i1-amount', '7654321'], ['fc-expense-e1-amount', '3333333']] as const) {
    await page.getByTestId(id).fill(value)
    await page.getByTestId(id).press('Tab')
  }
  await page.getByTestId('fc-asset-a1-portfolio').selectOption({ index: 1 })
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-earliest')).toContainText('세', { timeout: 30_000 })
}

for (const [width, zoom] of [[768, false], [820, false], [1180, false], [1280, false], [1440, false], [820, true], [1280, true]] as const) {
  const at = `${width}${zoom ? ' with 200% text' : ''}`
  test(`the lab's figures do not lie on each other at ${at}`, async ({ page }) => {
    if (zoom) await largeText(page)
    await open(page, width, 'lab')
    await expect.poll(() => overlapOffenders(page, '[data-testid="display"] .read__cells')).toEqual([])
  })

  test(`the forecast's figures do not lie on each other at ${at}`, async ({ page }) => {
    if (zoom) await largeText(page)
    await open(page, width, 'forecast')
    await fillPlan(page)
    await expect.poll(() => overlapOffenders(page, '[data-testid="forecast-readout"]')).toEqual([])
  })
}

const styleOf = (target: Locator) => target.evaluate((el) => ({ color: getComputedStyle(el).color, fill: getComputedStyle(el).backgroundColor, filter: getComputedStyle(el).filter }))

/** A red button stays red under the pointer, pressed, focused and disabled: the word for a plain one, the fill for a strong one. */
async function staysRed(page: Page, target: Locator, part: 'color' | 'fill', red: string): Promise<void> {
  await expect.poll(async () => (await styleOf(target))[part], 'at rest').toBe(red)
  await target.hover()
  expect((await styleOf(target))[part], 'hover').toBe(red)
  await page.mouse.down()
  expect((await styleOf(target))[part], 'active').toBe(red)
  // Let go elsewhere, so that nothing is pressed.
  await page.mouse.move(0, 0)
  await page.mouse.up()
  await target.focus()
  expect((await styleOf(target))[part], 'focus').toBe(red)
  await target.evaluate((el: HTMLButtonElement) => (el.disabled = true))
  await target.hover({ force: true })
  expect((await styleOf(target))[part], 'disabled').toBe(red)
  await target.evaluate((el: HTMLButtonElement) => (el.disabled = false))
}

for (const [scheme, red] of [['light', 'rgb(201, 0, 20)'], ['dark', 'rgb(255, 122, 115)']] as const) {
  test(`the halt buttons stay red in every state, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page, 1280, 'home')
    await staysRed(page, page.getByTestId('halt-button'), 'color', red)
    await page.getByTestId('halt-button').click()
    await staysRed(page, page.getByTestId('halt-confirm'), 'fill', 'rgb(215, 0, 21)')
  })

  test(`the delete buttons of the lab stay red in every state, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page, 1280, 'lab')
    await page.getByRole('button', { name: '내 프리셋으로 저장' }).first().click()
    await page.getByText('내 프리셋 1개').click()
    await staysRed(page, page.getByTestId('delete-portfolio').first(), 'color', red)
    await staysRed(page, page.locator('.btn--destroy', { hasText: '삭제' }).first(), 'color', red)
  })
}

test('the card that says dollars are short wears the warning colours of the phone', async ({ page }) => {
  for (const [scheme, ink, wash] of [['light', 'rgb(166, 60, 0)', 'rgb(255, 241, 220)'], ['dark', 'rgb(255, 179, 64)', 'rgb(51, 36, 12)']] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page, 1280, 'home')
    const card = page.getByTestId('home-status')
    await expect(card).toHaveAttribute('data-state', 'short')
    expect((await styleOf(card)).fill).toBe(wash)
    expect((await styleOf(card.locator('.acct-state__glyph'))).color).toBe(ink)
  }
})

const curve = Array.from({ length: 200 }, (_, i) => ({ date: new Date(Date.UTC(1999, 5, 20 + i)).toISOString().slice(0, 10), totalUsd: (12000 + i * 9 + 420 * Math.sin(i / 11)).toFixed(2) }))

for (const width of WIDTHS) {
  test(`home's curve at ${width} has its values and days beside it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const gw = freshGateway()
    gw.account.curve = curve
    await useGateway(page, gw)
    await page.goto('/#/home')
    const chart = page.getByTestId('curve')
    await expect(chart.locator('.trend__values span').first()).toHaveText(/^\$[\d.]+K$/)
    expect(await chart.locator('.trend__values span').count()).toBeGreaterThanOrEqual(3)
    await expect(chart.locator('.trend__days span')).toHaveText([/^(1999|2000)/, /^(1999|2000|\d+월)/, /^(1999|2000|\d+월)/])
    await expect(chart.getByTestId('curve-reading')).toContainText('2000-01-05')
  })
}

/** `[text, left, right, y]` of every word of the last drawing of each canvas under `within`, with the canvas's width. */
const words = (page: Page, within: string) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLCanvasElement>(`${selector} canvas`)]
        .filter((canvas) => canvas.getBoundingClientRect().width > 0)
        .map((canvas) => ({ width: canvas.getBoundingClientRect().width, words: (window as unknown as { canvasSpans(c: HTMLCanvasElement): [string, number, number, number][] }).canvasSpans(canvas) })),
    within,
  )

const DATE = /^\d{4}(\.\d{2})?$|^\d{2}\.\d{2}$/

/** What is wrong with the words drawn in the charts: cut at an edge, or two dates of the axis nearly touching. */
async function chartWords(page: Page, within: string): Promise<string[]> {
  const out: string[] = []
  for (const { width, words: drawn } of await words(page, within)) {
    for (const [text, left, right] of drawn) if (left < -0.5 || right > width + 0.5) out.push(`"${text}" is cut (${Math.round(left)}..${Math.round(right)} of ${Math.round(width)})`)
    const dates = drawn.filter(([text]) => DATE.test(text)).sort((a, b) => a[1] - b[1])
    for (let i = 1; i < dates.length; i++) if (dates[i]![1] - dates[i - 1]![2] < 12) out.push(`dates "${dates[i - 1]![0]}" and "${dates[i]![0]}" nearly touch`)
  }
  return out
}

for (const [width, zoom] of [[820, false], [1180, false], [1280, false], [1440, false], [820, true], [1180, true], [1280, true]] as const) {
  test(`the lab's charts at ${width}${zoom ? ' with 200% text' : ''} write their values and dates whole`, async ({ page }) => {
    await recordCanvasText(page)
    if (zoom) await largeText(page)
    await open(page, width, 'lab')
    // The wide screens draw these two charts in the stage only; a narrow one shows one of them at a time.
    for (const [chart, name, value] of [['chart-growth', '성장', /\d[KMB억만원]*$/], ['chart-drawdown', '낙폭', /^[-−]?\d+%$/]] as const) {
      const stage = page.locator(`[data-testid="display-charts"] [data-testid="${chart}"]`)
      if ((await stage.count()) === 0) await page.getByTestId('chart-switch').getByRole('radio', { name }).click({ force: true })
      await expect(stage.locator('canvas').first()).toBeVisible()
      const shown = () => words(page, `[data-testid="display-charts"] [data-testid="${chart}"]`)
      await expect.poll(async () => (await shown())[0]!.words.filter(([text]) => value.test(text)).length, `${chart} values`).toBeGreaterThanOrEqual(2)
      await expect.poll(async () => (await shown())[0]!.words.filter(([text]) => DATE.test(text)).length, `${chart} dates`).toBeGreaterThanOrEqual(2)
      await expect.poll(() => chartWords(page, `[data-testid="display-charts"] [data-testid="${chart}"]`)).toEqual([])
      // Each chart says where the record begins, and the drawdown its deepest point, with large text too.
      const drawn = (await shown())[0]!.words.map(([text]) => text).join(' | ')
      for (const word of ['대체 자산 포함', '실측', ...(chart === 'chart-drawdown' ? ['최대 낙폭'] : [])]) expect(drawn, `${chart} at ${width}`).toContain(word)
      // And the names do not lie on one another: the deepest point's stands a line clear of the zones'.
      const spans = (await shown())[0]!.words
      const names = spans.filter(([text]) => /^(대체 자산 포함|실측|최대 낙폭)/.test(text))
      const covered = names.flatMap(([a, left, right, y], i) => names.slice(i + 1).filter(([, l, r, other]) => l < right && r > left && Math.abs(other - y) < (zoom ? 26 : 13)).map(([b]) => `${a} / ${b}`))
      expect(covered, `${chart} at ${width}`).toEqual([])
    }
  })
}

const stocks = () =>
  ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'BRKB'].map((id, k) => ({ ...fifteenAssets()[0]!, id, name: id, group: '미국 주식', levels: fifteenAssets()[0]!.levels.map((v) => Math.round(v * (3 + k * 4.3) * 100) / 100) }))

for (const width of [820, 1280]) {
  test(`a stock card at ${width} says its low and high of the year`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: [...fifteenAssets(), ...stocks()] } }))
    await page.goto('/#/market')
    const range = page.getByTestId('market-quote-range-AAPL')
    await expect(range).toContainText(/1년 최저 \$[\d,]+\.\d{2}/)
    await expect(range).toContainText(/최고 \$[\d,]+\.\d{2}/)
    await expect.poll(() => overlapOffenders(page, '.quote')).toEqual([])
  })
}

test('the tab and the periods have the names the phone has', async ({ page }) => {
  await open(page, 1280, 'market')
  await expect(page.getByTestId('nav').locator('ul .tab__label')).toHaveText(['홈', '시장', '리밸런스', '백테스트', '전망', '기록'])
  await expect(page.locator('[data-testid^="market-period-"]')).toHaveText(['1일', '1주', '1개월', '3개월', '올해', '1년'])
  await expect(page.getByTestId('market-table-order')).toHaveText('1개월 높은 순')
  for (const [key, label] of [['change1d', '1일'], ['ytd', '올해'], ['change1y', '1년'], ['volatility', '변동성 3개월']] as const) await expect(page.getByTestId(`market-sort-${key}`)).toContainText(label)
})

test('the forecast names its one panel with a heading, and has tabs only where there are two', async ({ page }) => {
  await open(page, 1280, 'forecast')
  await expect(page.getByTestId('forecast').getByRole('tab')).toHaveCount(0)
  await expect(page.getByTestId('forecast').getByRole('heading', { name: '입력', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 820, height: 900 })
  await expect(page.getByTestId('forecast').getByRole('tab')).toHaveText(['입력', '결과'])
})

test('with 200% text a card names its figures on one line and the state mark holds its letter', async ({ page }) => {
  await largeText(page)
  await open(page, 1280, 'lab')
  const lines = await page.getByTestId('card-live').locator('dt').evaluateAll((terms) => terms.map((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))))
  expect(lines).toEqual([1, 1])
  await goTab(page, 'home')
  const mark = page.getByTestId('home-status').locator('.acct-state__glyph')
  await expect(mark).toBeVisible()
  expect(await mark.evaluate((el) => el.scrollHeight <= el.clientHeight && el.clientHeight >= parseFloat(getComputedStyle(el).fontSize))).toBe(true)
})

test("the market table's head words stand on one line at 1440", async ({ page }) => {
  await open(page, 1440, 'market')
  const bottoms = () =>
    page.locator('[data-testid="market-table"] thead th').evaluateAll((heads) =>
      heads.map((head) => {
        const words = document.createTreeWalker(head, NodeFilter.SHOW_TEXT)
        let word = words.nextNode()
        while (word && word.textContent!.trim() === '') word = words.nextNode()
        const range = document.createRange()
        range.selectNodeContents(word!)
        const lines = [...range.getClientRects()]
        return `${word!.textContent!.trim()} ${Math.round(lines[lines.length - 1]!.bottom)}`
      }),
    )
  await expect.poll(async () => new Set((await bottoms()).map((head) => head.split(' ').pop())).size, 'one line').toBe(1)
})
