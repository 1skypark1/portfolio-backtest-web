// The lab's past on a phone (#161, #186): the figure under what was put in, the chart with its choice, the two statistics,
// the share of real record, weights edited with the chart on screen,
// the sheets for the conditions, the portfolios and the evidence, and what stays true from 768. Synthetic data only.

import type { Locator, Page } from '@playwright/test'
import { encodeShareHash } from '../src/state/config'
import { defaultState } from '../src/state/defaults'
import { recordCanvasText } from './canvas-text'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

const PHONE = { width: 402, height: 874 }
test.use({ viewport: PHONE, hasTouch: true })

async function open(page: Page, hash = '#/lab'): Promise<void> {
  await page.goto(`/${hash}`)
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
}

const settled = (page: Page) => expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
const final = (page: Page) => page.getByTestId('phone-final').locator('.pbig__value')
const canvas = (page: Page) => page.getByTestId('display-charts').locator('canvas').first()
const row = (page: Page, id: 'weights' | 'conditions' | 'picker') => page.getByTestId(`phone-row-${id}`).getByRole('button')
const weights = (page: Page) => page.getByTestId('phone-weights')

/** The chart is drawn again as the screen makes room, so its box is waited for. */
const chartAbovePanel = (page: Page) =>
  expect
    .poll(async () => (await weights(page).boundingBox())!.y - ((await canvas(page).boundingBox())!.y + (await canvas(page).boundingBox())!.height), { message: 'the chart stays above the panel' })
    .toBeGreaterThanOrEqual(-1)

/** A shared link as a wide screen writes one. */
function link(change: (config: ReturnType<typeof config0>) => void): string {
  const config = config0()
  change(config)
  return encodeShareHash(config)
}
function config0() {
  const { portfolios, settings, customPresets } = defaultState()
  return { portfolios, settings, customPresets }
}

/** Every pressable thing of the phone's lab (and of an open sheet) that is smaller than 44px. A "?" takes its press in a
 * 44px area around its mark (help-tips.spec.ts). */
async function small(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = []
    for (const el of root.querySelectorAll('button:not(.tip__btn), summary, select, input:not([type="checkbox"]):not([type="radio"]), .segmented__item')) {
      const target = el.closest('.field__box') ?? el
      const rect = target.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (rect.height < 43.5 || rect.width < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 20)}" ${Math.round(rect.width)}x${Math.round(rect.height)}`)
    }
    return out
  })
}

test('leads with the final amount, the share of real ETF record and one chart, without the keys of the wide lab', async ({ page }) => {
  await open(page)
  await expect(final(page)).toHaveText(/원$/)
  await expect(page.getByTestId('phone-actual-share')).toContainText(/실제 ETF 기록 \d/)
  await expect(canvas(page)).toBeVisible()
  await expect(page.getByTestId('phone-cagr')).toContainText('%')
  await expect(page.getByTestId('phone-mdd')).toContainText('%')
  await expect(page.getByTestId('panelbar')).toHaveCount(0)
  await expect(page.getByTestId('display').getByTestId('data-freshness')).toBeVisible()
  // What was put in is the name over the figure; the unit word is set smaller.
  await expect(page.getByTestId('phone-final').locator('.pbig__label')).toContainText('1,000만원을 넣었다면')
  await expect(page.getByTestId('phone-final').locator('.pbig__value small')).toHaveText('만원')
  // Figure, chart, the two statistics, the share of real record, the weights: top to bottom.
  const tops = await Promise.all(
    [page.getByTestId('phone-final'), canvas(page), page.getByTestId('phone-cagr'), page.getByTestId('phone-actual-share'), page.getByTestId('phone-row-weights')].map(async (part) => (await part.boundingBox())!.y),
  )
  expect(tops).toEqual([...tops].sort((a, b) => a - b))
})

test('writes three years under the chart and amounts beside it, without a press', async ({ page }) => {
  await recordCanvasText(page)
  await open(page)
  const written = () =>
    canvas(page).evaluate((el) => (window as unknown as { canvasText(c: HTMLCanvasElement): [string, number][] }).canvasText(el as HTMLCanvasElement).map(([text]) => text))
  // The fixture's days run from 2000 to 2014.
  await expect.poll(async () => (await written()).filter((text) => /^\d{4}$/.test(text))).toEqual(['2000', '2007', '2014'])
  expect((await written()).filter((text) => /^(0|[\d,.]+[만억])$/.test(text)).length).toBeGreaterThanOrEqual(3)
  await page.getByTestId('phone-stat-mdd').click()
  await expect.poll(async () => (await written()).filter((text) => /^−?\d+%$/.test(text)).length).toBeGreaterThanOrEqual(3)
  await page.getByTestId('phone-stat-cagr').click()
  // The plot is reckoned from the card it is in: the dates do not touch.
  const box = (await canvas(page).boundingBox())!
  expect(box.width).toBeLessThan(PHONE.width - 32)
  const summary = (await page.getByTestId('display-charts').locator('summary').boundingBox())!
  const note = (await page.locator('.plab__dashnote').boundingBox())!
  // The disclosure and the dash note share one line.
  expect(Math.abs(summary.y + summary.height / 2 - (note.y + note.height / 2))).toBeLessThanOrEqual(2)
  expect((await canvas(page).boundingBox())!.width).toBe((await page.getByTestId('display-charts').boundingBox())!.width)
})

test('at 320 with doubled text the first and the last year stay under the chart and the middle one goes', async ({ page }) => {
  await recordCanvasText(page)
  await page.setViewportSize({ width: 320, height: 700 })
  // Set before the app starts, as a reader's own text size is: a chart reads it when it is drawn.
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = '200%')))
  await open(page)
  await canvas(page).scrollIntoViewIfNeeded()
  const years = () =>
    canvas(page).evaluate((el) => (window as unknown as { canvasText(c: HTMLCanvasElement): [string, number][] }).canvasText(el as HTMLCanvasElement).map(([text]) => text).filter((text) => /^\d{4}$/.test(text)))
  await expect.poll(years).toEqual(['2000', '2014'])
})

test('the choice over the chart switches the chart and the large figure', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('phone-stat-cagr')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('phone-stat-mdd').click()
  await expect(page.getByTestId('phone-stat-mdd')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('phone-final')).toHaveCount(0)
  await expect(page.getByTestId('phone-drawdown').locator('.pbig__value')).toHaveText(/^−.*%$/)
  await expect(page.getByTestId('chart-drawdown')).toBeVisible()
  await expect(page.getByTestId('chart-growth')).toHaveCount(0)
  await page.getByTestId('phone-stat-cagr').click()
  await expect(final(page)).toHaveText(/원$/)
  await expect(page.getByTestId('chart-growth')).toBeVisible()
})

test('edits weights with the chart on screen, dims the last result while they do not add to 100, and returns the focus', async ({ page }) => {
  await open(page)
  const before = await final(page).textContent()
  await row(page, 'weights').click()
  await expect(weights(page)).toBeFocused()
  // The figure, the share of real record and the whole chart stay above the panel.
  await chartAbovePanel(page)
  await expect(page.getByTestId('phone-mini-stats')).toContainText('최대 낙폭')
  await expect(page.getByTestId('phone-actual-share')).toBeInViewport()
  await expect(final(page)).toBeInViewport()

  const first = weights(page).getByTestId('weight-input').first()
  await first.fill('40')
  await expect(page.getByTestId('weight-total')).toContainText('남은 비중 10%p')
  await expect(page.getByTestId('phone-held')).toContainText('마지막 결과를 흐리게 표시 중.')
  await expect(final(page)).toHaveText(before!)
  await expect(page.locator('.plab__figure')).toHaveCSS('opacity', '0.55')
  await expect(canvas(page)).toBeVisible()

  await weights(page).getByTestId('fill-remainder').click()
  await expect(page.getByTestId('weight-total')).toContainText('100%')
  // The button is gone; the focus is still in the panel.
  await expect(weights(page)).toBeFocused()
  await expect(page.getByTestId('phone-held')).toHaveCount(0)
  await settled(page)
  await expect(final(page)).not.toHaveText(before!)

  await weights(page).getByRole('button', { name: '닫기' }).click()
  await expect(weights(page)).toHaveCount(0)
  await expect(row(page, 'weights')).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(weights(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(weights(page)).toHaveCount(0)
  await expect(row(page, 'weights')).toBeFocused()
})

test.describe('on a 390x844 phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the weights sheet puts the tab bar and the menu button away and holds four assets under the chart', async ({ page }) => {
    await open(page)
    const bar = page.getByTestId('tab-lab')
    const menu = page.getByTestId('phone-menu-open')
    await row(page, 'weights').click()
    await expect(bar).toBeHidden()
    await expect(menu).toBeHidden()
    const rows = weights(page).getByTestId('asset-row')
    await expect(rows).toHaveCount(4)
    for (const li of await rows.all()) await expect(li.getByTestId('weight-input')).toBeInViewport({ ratio: 1 })
    await chartAbovePanel(page)
    // The sum is there without a scroll, also when it is right.
    await expect(page.getByTestId('weight-total')).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('weight-total')).toContainText('합계 100%')
    await expect(page.getByTestId('weight-total')).toContainText('남은 비중 0%p')

    await page.keyboard.press('Escape')
    await expect(bar).toBeVisible()
    await expect(menu).toBeVisible()
    await expect(row(page, 'weights')).toBeFocused()

    await page.keyboard.press('Enter')
    await weights(page).getByRole('button', { name: '닫기' }).click()
    await expect(bar).toBeVisible()
    await expect(menu).toBeVisible()
    await expect(row(page, 'weights')).toBeFocused()
  })
})

test('moves a weight by one point with its buttons, also while its field has the focus', async ({ page }) => {
  await open(page)
  await row(page, 'weights').click()
  const first = weights(page).getByTestId('asset-row').first()
  const field = first.getByTestId('weight-input')
  const down = first.getByRole('button', { name: /비중 1%p 내리기$/ })
  const up = first.getByRole('button', { name: /비중 1%p 올리기$/ })
  const start = Number(await field.inputValue())
  await down.click()
  await expect(field).toHaveValue(String(start - 1))
  await expect(page.getByTestId('weight-total')).toContainText('남은 비중 1%p')
  await field.focus()
  await up.click()
  await expect(field).toHaveValue(String(start))
  // The keyboard reaches them and they keep the focus.
  await up.focus()
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue(String(start + 1))
  await expect(up).toBeFocused()
  await expect(page.getByTestId('weight-total')).toContainText('1%p 초과')
  // The ends of the range: nothing happens and the button keeps the focus.
  await field.fill('0')
  await down.focus()
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('0')
  await expect(down).toBeFocused()
})

/** A finger or the mouse pulled from one point by (dx, dy). */
async function pull(page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 })
  await page.mouse.up()
}

const middle = async (target: Locator) => {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('the weights panel closes by pulling its grabber down and by a press outside, not by reading the chart', async ({ page }) => {
  await open(page)
  const title = weights(page).getByRole('heading', { name: '비중' })

  await row(page, 'weights').click()
  await pull(page, await middle(title), 0, 30)
  await expect(weights(page), 'a short pull springs back').toBeVisible()
  await pull(page, await middle(title), 0, 120)
  await expect(weights(page)).toHaveCount(0)
  await expect(row(page, 'weights')).toBeFocused()

  await page.keyboard.press('Enter')
  await chartAbovePanel(page)
  await pull(page, await middle(canvas(page)), 90, 0)
  await expect(weights(page), 'a drag over the chart reads values').toBeVisible()
  await pull(page, await middle(canvas(page)), 0, 120)
  await expect(weights(page)).toBeVisible()
  await canvas(page).click()
  await expect(weights(page), 'so does a press on it').toBeVisible()
  await weights(page).locator('.plab__asset').first().click()
  await expect(weights(page)).toBeVisible()

  await final(page).click()
  await expect(weights(page)).toHaveCount(0)
  await expect(row(page, 'weights')).toBeFocused()
})

test('keeps the last result when only the portfolio being looked at fails and another still computes', async ({ page }) => {
  await open(page, link((c) => void c.portfolios.push({ ...c.portfolios[0]!, id: 'p2', name: '둘째', nameIsAuto: false, colorSlot: 1 })))
  await expect(page.getByTestId('phone-hidden-conditions')).toContainText('비교 구성 1개')
  const before = await final(page).textContent()
  await row(page, 'weights').click()
  await weights(page).getByTestId('weight-input').first().fill('40')
  await expect(page.getByTestId('phone-held')).toBeVisible()
  await expect(final(page)).toHaveText(before!)
})

test('shows why a result is what it is, from the row under the figure, also while the weights are open', async ({ page }) => {
  await open(page)
  const share = page.getByTestId('phone-actual-share')
  await share.click()
  const sheet = page.getByTestId('phone-evidence')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('reliability-timelines').locator('li.timeline__row')).toHaveCount(4)
  await expect(sheet.getByTestId('source-list').locator('li')).not.toHaveCount(0)
  await expect(sheet).toContainText('과거 성과는 미래 수익을 보장하지 않습니다')
  expect(await overflowOffenders(page)).toEqual([])
  expect(await small(sheet)).toEqual([])
  await sheet.getByRole('button', { name: '닫기' }).click()
  await expect(sheet).toBeHidden()
  await expect(share).toBeFocused()

  await row(page, 'weights').click()
  await share.click()
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(share).toBeFocused()
  await expect(weights(page)).toBeVisible()
})

test('picks a preset as one more portfolio and leaves the saved ones as they were', async ({ page }) => {
  await open(page)
  const mine = await page.getByTestId('phone-row-picker').locator('.plab__detail').textContent()
  await row(page, 'picker').click()
  const sheet = page.getByTestId('phone-picker')
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(1)
  await expect(sheet).toContainText('지금 구성은 그대로 남습니다')
  expect(await small(sheet)).toEqual([])
  await sheet.getByRole('button', { name: 'QQQ 100%', exact: true }).click()
  await expect(sheet).toBeHidden()
  await expect(row(page, 'picker')).toBeFocused()
  await expect(page.getByTestId('phone-row-picker')).toContainText('QQQ 100%')
  await settled(page)

  await page.keyboard.press('Enter')
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(2)
  // The same preset again selects what is there instead of adding it twice.
  await sheet.getByTestId('phone-pick-preset').getByRole('button', { name: 'QQQ 100%', exact: true }).click()
  await row(page, 'picker').click()
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(2)
  await sheet.getByTestId('phone-pick-portfolio').getByRole('button', { name: new RegExp(mine!.slice(0, 7)) }).first().click()
  await expect(page.getByTestId('phone-row-picker')).toContainText(mine!)
})

test('changes the period, the rebalancing and the monthly amount in a sheet', async ({ page }) => {
  await open(page)
  await row(page, 'conditions').click()
  const sheet = page.getByTestId('phone-conditions')
  await expect(sheet).toBeVisible()
  expect(await small(sheet)).toEqual([])
  expect(await overflowOffenders(page)).toEqual([])
  await sheet.getByRole('radio', { name: '최근 5년' }).check()
  await sheet.getByTestId('rule-select').selectOption('annual')
  await sheet.getByTestId('monthly-amount').fill('500000')
  await sheet.getByRole('button', { name: '닫기' }).click()
  await expect(row(page, 'conditions')).toBeFocused()
  await expect(page.getByTestId('phone-row-conditions')).toContainText('최근 5년 · 리밸런싱 매년 · 매달 50만원')
  await settled(page)
  await expect(page.getByTestId('phone-final')).toContainText('넣은 돈')
})

test("edits a portfolio's own rule, since the common one does not reach it", async ({ page }) => {
  await open(page, link((c) => void (c.portfolios[0]!.rebalance = { kind: 'calendar', period: 'monthly' })))
  await expect(page.getByTestId('phone-row-conditions')).toContainText('리밸런싱 매월')
  await row(page, 'conditions').click()
  const sheet = page.getByTestId('phone-conditions')
  const rule = sheet.getByTestId('rule-select')
  await expect(sheet.getByRole('combobox', { name: '이 구성의 리밸런싱' })).toHaveValue('monthly')
  await rule.focus()
  await rule.selectOption('inherit')
  // The same control, now editing the common rule.
  await expect(rule).toBeFocused()
  await expect(sheet.getByRole('combobox', { name: '공통 규칙' })).toHaveValue('semiannual')
})

test('opens a configuration shared from a wide screen, from home, and says what of it has no control here', async ({ page }) => {
  await page.goto('/#/home')
  await page.waitForSelector('[data-testid="home"], [data-testid="login"], [data-testid="gateway-error"]', { timeout: 20_000 })
  const shared = link((c) => {
    c.portfolios[0] = { ...c.portfolios[0]!, name: 'Mac에서 만든 구성', nameIsAuto: false }
    c.settings = { ...c.settings, feeBps: 10, taxRatePct: 22 }
  })
  await page.evaluate((hash) => void (window.location.hash = hash), shared)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/lab')
  await expect(page.getByTestId('phone-row-picker')).toContainText('Mac에서 만든 구성')
  await expect(page.getByTestId('phone-hidden-conditions')).toContainText('수수료 10bp')
  await expect(page.getByTestId('phone-hidden-conditions')).toContainText('세금 22%')
  await expect(page.getByTestId('notice')).toBeVisible()
  await page.getByRole('button', { name: '이전 설정으로 되돌리기' }).click()
  await expect(page.getByTestId('phone-row-picker')).not.toContainText('Mac에서 만든 구성')
})

test('says that it is computing until the first result is up', async ({ page }) => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  await page.route('**/*.wasm', async (route) => {
    // The first fetch loads the data's checks; the run's own worker asks next.
    asked += 1
    if (asked > 1) await held
    await route.fallback()
  })
  await page.goto('/#/lab')
  // Until the first run answers, the lab's own splash says so, as from 768.
  await expect(page.getByTestId('computing')).toContainText('계산')
  await expect(page.getByTestId('phone-final')).toHaveCount(0)
  release()
  await expect(page.getByTestId('phone-final')).toBeVisible()
})

test('says why there is no number when the engine fails', async ({ page }) => {
  const message = '엔진이 이 조합을 계산하지 못했습니다.'
  await page.route('**/assets/worker-*.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `self.onmessage = (e) => { const m = e.data; if (m.type === 'run' || m.type === 'compare') self.postMessage({ type: 'error', id: m.id, message: ${JSON.stringify(message)} }) }
self.postMessage({ type: 'ready' })`,
    }),
  )
  await page.goto('/#/lab')
  await expect(page.getByTestId('phone-lab-error')).toContainText(`계산하지 못했습니다. ${message}`, { timeout: 20_000 })
  await expect(page.getByTestId('run-error')).toContainText('아직 보여 줄 결과가 없습니다')
  await expect(page.getByTestId('phone-final')).toHaveCount(0)
})

/** How often each sentence that ends in "다." is on the lab as a reader sees it, "?" included; the repeated ones. */
async function repeated(page: Page): Promise<string[]> {
  const text = await page.getByTestId('lab').innerText()
  const seen = new Map<string, number>()
  for (const line of text.split('\n'))
    for (const part of line.split(/(?<=다\.)\s*|:\s/))
      if (part.trim().endsWith('다.')) seen.set(part.trim(), (seen.get(part.trim()) ?? 0) + 1)
  return [...seen].filter(([, n]) => n > 1).map(([sentence, n]) => `${n}× ${sentence}`)
}

test('says why a portfolio fails once, whether or not a last result stays', async ({ page }) => {
  // Held: the result is on screen, dimmed, and the reason is beside it.
  await open(page)
  await row(page, 'weights').click()
  await weights(page).getByTestId('weight-input').first().fill('40')
  await weights(page).getByRole('button', { name: '닫기' }).click()
  await expect(page.getByTestId('phone-held')).toContainText('모자라')
  expect(await repeated(page)).toEqual([])
  expect((await page.getByTestId('lab').innerText()).split('모자라').length - 1).toBe(1)

  // Nothing to keep (the page opens with the failing weights): the reason, and the way to fix it.
  await page.reload()
  const none = page.getByTestId('phone-no-result')
  await expect(none).toContainText('결과가 없습니다.')
  await expect(none).toContainText('모자라')
  await expect(page.getByTestId('phone-final')).toHaveCount(0)
  expect(await repeated(page)).toEqual([])
  await none.getByRole('button', { name: '비중 고치기' }).click()
  await weights(page).getByTestId('fill-remainder').click()
  await weights(page).getByRole('button', { name: '닫기' }).click()
  await expect(page.getByTestId('phone-final')).toBeVisible()
})

test('offers the presets when there is no portfolio at all', async ({ page }) => {
  await open(page, link((c) => void (c.portfolios = [])))
  await expect(page.getByTestId('phone-no-result')).toContainText('구성이 없습니다.')
  expect(await repeated(page)).toEqual([])
  const choose = page.getByTestId('phone-no-result').getByRole('button', { name: '프리셋 고르기' })
  await choose.click()
  await page.keyboard.press('Escape')
  await expect(choose).toBeFocused()
  await choose.click()
  await page.getByTestId('phone-picker').getByRole('button', { name: 'QQQ 100%', exact: true }).click()
  await expect(page.getByTestId('phone-final')).toBeVisible()
  await expect(row(page, 'picker')).toBeFocused()
})

test('offers the way back when the actual-ETF-only mode leaves nothing', async ({ page }) => {
  await open(page, link((c) => (c.settings = { ...c.settings, dataMode: 'actualOnly', periodPreset: 'custom', customStart: '2000-01-03', customEnd: '2001-12-31' })))
  await expect(page.getByTestId('phone-no-result')).toBeVisible()
  await page.getByTestId('actual-only-off').click()
  await expect(page.getByTestId('phone-final')).toBeVisible()
  await expect(row(page, 'conditions')).toBeFocused()
})

test("keeps the engine's own warning that the Korean tax figure is an estimate", async ({ page }) => {
  await open(page, link((c) => (c.settings = { ...c.settings, taxMode: 'korea', taxRatePct: 22 })))
  await expect(page.getByTestId('phone-hidden-conditions')).toContainText('한국 세제 추정(양도세 22%)')
  await expect(page.locator('[data-testid="run-warning"][data-code="tax_is_estimate"]')).toBeVisible()
})

test('opens its explanations from "?" inside the sheets and gives the focus back', async ({ page }) => {
  await open(page)
  for (const [sheet, opener, name, text] of [
    ['phone-conditions', () => row(page, 'conditions'), '리밸런싱 설명', '실행 시점:'],
    ['phone-evidence', () => page.getByTestId('phone-actual-share'), '종목별 데이터 수준 타임라인 설명', '구간별 출처와 주석'],
  ] as const) {
    await opener().click()
    const tip = page.getByTestId(sheet).getByRole('button', { name, exact: true })
    await tip.click()
    await expect(page.locator('.tip__pop')).toContainText(text)
    await page.keyboard.press('Escape')
    await expect(page.locator('.tip__pop')).toHaveCount(0)
    await expect(tip).toBeFocused()
    await expect(page.getByTestId(sheet)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId(sheet)).toBeHidden()
    await expect(opener()).toBeFocused()
  }
})

test('keeps what was typed when the phone is turned', async ({ page }) => {
  await open(page)
  await row(page, 'weights').click()
  await weights(page).getByTestId('weight-input').first().fill('40')
  await expect(page.getByTestId('phone-held')).toBeVisible()
  await page.setViewportSize({ width: 874, height: 402 })
  await expect(page.getByTestId('panelbar')).toBeVisible()
  await expect(page.getByTestId('weight-input').first()).toHaveValue('40')
  await page.setViewportSize(PHONE)
  await expect(page.getByTestId('phone-row-weights')).toContainText('40%')
})

test('a sheet does not outlive the screen it was opened on', async ({ page }) => {
  await open(page)
  await row(page, 'conditions').click()
  await expect(page.getByTestId('phone-conditions')).toBeVisible()
  await page.evaluate(() => void (window.location.hash = '#/market'))
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.getByTestId('tab-lab').click()
  await expect(page.getByTestId('phone-final')).toBeVisible()
})

for (const [width, height] of [
  [320, 700],
  [390, 844],
  [402, 874],
] as const) {
  test(`does not overflow and takes presses in 44px at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await open(page)
    await expect(canvas(page)).toBeVisible()
    expect(await overflowOffenders(page), 'screen').toEqual([])
    expect(await small(page.getByTestId('lab')), 'screen').toEqual([])
    // What the chart keeps folded takes presses in 44px too.
    await page.getByTestId('display-charts').locator('summary').click()
    expect(await small(page.getByTestId('display-charts')), 'chart tools').toEqual([])
    expect(await overflowOffenders(page), 'chart tools').toEqual([])
    await page.getByTestId('display-charts').locator('summary').click()
    await row(page, 'weights').click()
    await weights(page).getByTestId('weight-input').first().fill('40')
    expect(await overflowOffenders(page), 'weights').toEqual([])
    expect(await small(weights(page)), 'weights').toEqual([])
    await chartAbovePanel(page)
  })
}

test('keeps the two statistics side by side at 320', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await open(page)
  const cagr = (await page.getByTestId('phone-cagr').boundingBox())!
  const mdd = (await page.getByTestId('phone-mdd').boundingBox())!
  expect(mdd.y).toBe(cagr.y)
})

test('offers the periods as buttons of one height, not a broken capsule', async ({ page }) => {
  for (const width of [320, 402]) {
    await page.setViewportSize({ width, height: 874 })
    await open(page)
    await row(page, 'conditions').click()
    const sheet = page.getByTestId('phone-conditions')
    const boxes = await sheet.getByTestId('period-presets').locator('.segmented__item span').evaluateAll((spans) => spans.map((s) => Math.round(s.getBoundingClientRect().height)))
    expect(new Set(boxes)).toEqual(new Set([50]))
    expect((await sheet.getByTestId('rule-select').boundingBox())!.height).toBe(50)
    await page.keyboard.press('Escape')
  }
})

test('writes no year over another in the evidence', async ({ page }) => {
  await open(page)
  await page.getByTestId('phone-actual-share').click()
  const overlaps = await page.getByTestId('phone-evidence').locator('.timeline__tick:visible').evaluateAll((ticks) => {
    const boxes = ticks.map((t) => t.getBoundingClientRect())
    return boxes.filter((b, i) => i > 0 && b.left < boxes[i - 1]!.right - 0.5).length
  })
  expect(overlaps).toBe(0)
})

test('from 768 the lab is the wide one', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 })
  await open(page)
  await expect(page.getByTestId('panelbar')).toBeVisible()
  await expect(page.getByTestId('phone-row-weights')).toHaveCount(0)
})

test('keeps the amounts of the result on screen beside it while the next one computes', async ({ page }) => {
  // The engine's replies can be held back, so that the last result is still up after a condition has changed.
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      if ((window as unknown as { holdEngine?: boolean }).holdEngine) return
      return (send as (...a: unknown[]) => void).apply(this, args)
    } as typeof send
  })
  await open(page)
  await page.evaluate(() => void ((window as unknown as { holdEngine: boolean }).holdEngine = true))
  await row(page, 'conditions').click()
  await page.getByTestId('monthly-amount').fill('500000')
  await page.getByTestId('monthly-amount').blur()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'true')
  await expect(page.getByTestId('phone-final')).not.toContainText('매달')
})

test('says how won amounts were converted, with the evidence', async ({ page }) => {
  await open(page)
  await page.getByTestId('phone-actual-share').click()
  await expect(page.getByTestId('phone-evidence')).toContainText('환율 변동은 반영하지 않아')
})

test('deletes a portfolio from the picker and keeps the focus in it', async ({ page }) => {
  await open(page)
  const mine = (await page.getByTestId('phone-row-picker').locator('.plab__detail').textContent())!
  await row(page, 'picker').click()
  const sheet = page.getByTestId('phone-picker')
  await sheet.getByRole('button', { name: 'QQQ 100%', exact: true }).click()
  await settled(page)
  await row(page, 'picker').click()
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(2)
  expect(await small(sheet)).toEqual([])
  await expect(sheet.locator('[data-testid="phone-pick-portfolio"] [aria-current="true"]')).toContainText('QQQ 100%')
  // There is no undo, so the row asks once more before it goes.
  const remove = sheet.getByRole('button', { name: 'QQQ 100% 삭제' })
  const cancel = sheet.getByRole('button', { name: '취소' })
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(2)
  await expect(sheet.getByTestId('phone-pick-portfolio').nth(1)).toContainText('지울까요?')
  await expect(cancel).toBeFocused()
  expect(await small(sheet)).toEqual([])
  expect(await overflowOffenders(page)).toEqual([])
  // 지우기 is red and is not where 삭제 was: a second press in the same place removes nothing.
  const yes = sheet.getByRole('button', { name: 'QQQ 100% 지우기' })
  await expect(yes).toHaveCSS('background-color', 'rgb(215, 0, 21)')
  await page.keyboard.press('Enter')
  await expect(cancel).toHaveCount(0)
  await expect(remove).toBeFocused()
  const at = (await remove.boundingBox())!
  await remove.click()
  const confirm = (await yes.boundingBox())!
  expect(confirm.y >= at.y + at.height || confirm.x + confirm.width <= at.x).toBe(true)
  await cancel.click()
  // Another row's button moves the question, and closing the sheet drops it.
  await remove.click()
  await sheet.getByRole('button', { name: `${mine} 삭제` }).click()
  await expect(sheet.getByTestId('phone-pick-portfolio').getByText('지울까요?')).toHaveCount(1)
  await expect(sheet.getByTestId('phone-pick-portfolio').first()).toContainText('지울까요?')
  await page.keyboard.press('Escape')
  await row(page, 'picker').click()
  await expect(cancel).toHaveCount(0)
  await remove.click()
  await sheet.getByRole('button', { name: 'QQQ 100% 지우기' }).click()
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(1)
  await expect(sheet.getByTestId('phone-pick-portfolio').getByRole('button').first()).toBeFocused()
  await expect(page.getByTestId('phone-row-picker')).toContainText(mine)
  // The last one too, as on a wide screen: the focus goes to the presets that are left to press.
  await sheet.getByTestId('phone-pick-portfolio').getByRole('button', { name: /삭제$/ }).click()
  await sheet.getByRole('button', { name: /지우기$/ }).click()
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(0)
  await expect(sheet.getByTestId('phone-pick-preset').first().getByRole('button')).toBeFocused()
})

test('keeps the evidence inside the sheet at the doubled text size', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await page.getByTestId('phone-actual-share').click()
  await expect(page.getByTestId('phone-evidence')).toBeVisible()
  expect(await overflowOffenders(page)).toEqual([])
})
