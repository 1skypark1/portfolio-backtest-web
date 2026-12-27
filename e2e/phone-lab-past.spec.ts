// The lab's past on a phone (#161, #186): the figure under what was put in, the chart with its choice, the two statistics,
// the share of real record, weights edited with the chart on screen,
// the sheets for the conditions, the portfolios and the evidence, and what stays true from 768. Synthetic data only.

import type { Locator, Page } from '@playwright/test'
import type { Dataset } from '../src/engine/types'
import { encodeShareHash } from '../src/state/config'
import { defaultState } from '../src/state/defaults'
import { recordCanvasText } from './canvas-text'
import { expect, test } from './fixtures'
import { buildFixture } from './fixtures/make-fixture'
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
  await page.getByTestId('phone-chart-drawdown').click()
  await expect.poll(async () => (await written()).filter((text) => /^−?\d+%$/.test(text)).length).toBeGreaterThanOrEqual(3)
  await page.getByTestId('phone-chart-growth').click()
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
  await expect(page.getByTestId('phone-chart-growth')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('phone-chart-drawdown').click()
  await expect(page.getByTestId('phone-chart-drawdown')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('phone-final')).toHaveCount(0)
  await expect(page.getByTestId('phone-drawdown').locator('.pbig__value')).toHaveText(/^−.*%$/)
  await expect(page.getByTestId('chart-drawdown')).toBeVisible()
  await expect(page.getByTestId('chart-growth')).toHaveCount(0)
  await page.getByTestId('phone-chart-growth').click()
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
  // One card says both.
  await expect(page.getByTestId('phone-lab-error')).toContainText('아직 보여 줄 결과가 없습니다')
  await expect(page.getByTestId('run-error')).toHaveCount(1)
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
  await expect(page.getByTestId('phone-held')).toContainText('100%가 되면 다시 계산합니다')
  expect(await repeated(page)).toEqual([])
  expect((await page.getByTestId('lab').innerText()).split('100%가 되면').length - 1).toBe(1)

  // Nothing to keep (the page opens with the failing weights): the reason, and the way to fix it.
  await page.reload()
  const none = page.getByTestId('phone-no-result')
  await expect(none).toContainText('결과가 없습니다.')
  await expect(none).toContainText('비중 합계가 90%입니다')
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

/** The same place on the glass, pressed twice, as a quick finger does: not a locator, which would follow what moved. */
async function twice(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  const at = await middle(target)
  await page.mouse.click(at.x, at.y)
  await page.mouse.click(at.x, at.y)
}

for (const [width, height, large] of [
  [402, 874, false],
  [320, 700, false],
  [402, 874, true],
] as const)
  test(`nothing under a finger moves while weights are edited, at ${width}${large ? ' with large text' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await open(page)
    if (large) await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await row(page, 'weights').click()
    const rows = weights(page).getByTestId('asset-row')
    const second = rows.nth(1)
    const down = second.getByRole('button', { name: /비중 1%p 내리기$/ })
    await down.scrollIntoViewIfNeeded()
    const places = async () => {
      const panel = (await weights(page).boundingBox())!
      return [panel.y, panel.height, (await down.boundingBox())!.y, (await page.getByTestId('weight-total').boundingBox())!.y]
    }
    const before = await places()
    const sheetScroll = () => weights(page).evaluate((el) => [el, ...el.querySelectorAll('*')].map((n) => n.scrollTop))
    const scrolled = await sheetScroll()
    const values = () => rows.getByTestId('weight-input').evaluateAll((inputs) => inputs.map((i) => Number((i as HTMLInputElement).value)))
    const [a, b, c, d] = await values()
    // The sum leaves 100% at the first press: the second lands on the same button.
    await twice(page, down)
    await expect.poll(values).toEqual([a, b! - 2, c, d])
    await expect(page.getByTestId('phone-held')).toBeVisible()
    await expect.poll(places).toEqual(before)
    const fill = weights(page).getByTestId('fill-remainder')
    await fill.click()
    await expect(page.getByTestId('weight-total')).toContainText('100%')
    await expect(fill).toBeDisabled()
    await expect(page.getByTestId('phone-held')).toHaveCount(0)
    // With large text the button follows the rows, and reaching it scrolled the sheet: back to where the eye was.
    await weights(page).evaluate((el, tops) => [el, ...el.querySelectorAll('*')].forEach((n, i) => void (n.scrollTop = tops[i]!)), scrolled)
    await expect.poll(places).toEqual(before)
  })

const PICKER_SIZES = [
  [390, false],
  [320, false],
  [390, true],
  [320, true],
] as const

/** The sheet rises as it opens: a place is read once it has arrived. */
const arrived = (page: Page) => expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)

/** Three portfolios with the last one looked at, and the picker open on them. */
async function threePortfolios(page: Page, width: number, large: boolean): Promise<Locator> {
  await page.setViewportSize({ width, height: 844 })
  await open(page)
  if (large) await page.addStyleTag({ content: 'html { font-size: 200% }' })
  const sheet = page.getByTestId('phone-picker')
  for (const name of ['S&P 500 100% (SPY)', 'QQQ 100%']) {
    await row(page, 'picker').click()
    await sheet.getByRole('button', { name, exact: true }).click()
    await settled(page)
  }
  await row(page, 'picker').click()
  // A mounted dialog can already contain all three rows before showModal starts its entrance animation.
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('phone-pick-portfolio')).toHaveCount(3)
  await arrived(page)
  return sheet
}

/** Where a finger lands: the place is kept, so that what comes under it afterwards is what gets the next press. */
async function place(target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded()
  return middle(target)
}
const press = (page: Page, at: { x: number; y: number }) => page.mouse.click(at.x, at.y)
const looked = (sheet: Locator) => sheet.locator('[data-testid="phone-pick-portfolio"] [aria-current="true"]')

for (const [width, large] of PICKER_SIZES)
  test(`a second press where 지우기 or 취소 was never picks a portfolio, at ${width}${large ? ' with large text' : ''}`, async ({ page }) => {
    const sheet = await threePortfolios(page, width, large)
    const rows = sheet.getByTestId('phone-pick-portfolio')
    for (const i of [0, 1, 2]) {
      const item = rows.nth(i)
      const remove = item.getByRole('button', { name: /지우기$/ })
      const at = await place(remove)
      const before = (await remove.boundingBox())!
      // 지우기 twice: the question, and then 취소 under the same finger.
      await press(page, at)
      await press(page, at)
      await expect(sheet).toBeVisible()
      await expect(item.getByTestId('pick-keep')).toHaveCount(0)
      await expect(rows).toHaveCount(3)
      await expect(looked(sheet)).toContainText('QQQ 100%')
      // 취소 is where 지우기 was, so that 취소 twice only asks again.
      await press(page, at)
      const cancel = item.getByRole('button', { name: '취소' })
      const after = (await cancel.boundingBox())!
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(after[side] - before[side]), `row ${i} ${side}`).toBeLessThanOrEqual(1)
      const back = await place(cancel)
      await press(page, back)
      await press(page, back)
      await expect(sheet).toBeVisible()
      await expect(rows).toHaveCount(3)
      await expect(item.getByRole('button')).toHaveText(['지우기', '취소'])
      await item.getByRole('button', { name: '취소' }).click()
      await expect(looked(sheet)).toContainText('QQQ 100%')
    }
  })

for (const [width, large] of PICKER_SIZES)
  for (const i of [0, 1, 2])
    test(`a second press on the confirming 지우기 of row ${i + 1} picks nothing, at ${width}${large ? ' with large text' : ''}`, async ({ page }) => {
      const sheet = await threePortfolios(page, width, large)
      const rows = sheet.getByTestId('phone-pick-portfolio')
      const names = await rows.locator('[data-pick-main] b').allTextContents()
      await rows.nth(i).getByRole('button', { name: /지우기$/ }).click()
      const at = await place(sheet.getByRole('button', { name: `${names[i]} 지우기` }))
      await press(page, at)
      await press(page, at)
      await expect(sheet).toBeVisible()
      await expect(rows).toHaveCount(2)
      expect(await rows.locator('[data-pick-main] b').allTextContents()).toEqual(names.filter((_, n) => n !== i))
      // The portfolio being looked at changes only when it was the one removed.
      await expect(looked(sheet)).toContainText(i === 2 ? names[0]! : names[2]!)
      await expect(sheet.getByTestId('phone-pick-gone')).toContainText(`${names[i]} 지웠습니다`)
      // Nothing to press has come under the finger.
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent ?? null, at)).toBeNull()
      // Gone rows are not kept past the sheet.
      await sheet.getByRole('button', { name: '닫기' }).click()
      await row(page, 'picker').click()
      await expect(sheet.getByTestId('phone-pick-gone')).toHaveCount(0)
    })

test('keeps the keyboard focus in the picker while rows are asked about, kept and removed', async ({ page }) => {
  const sheet = await threePortfolios(page, 390, false)
  const rows = sheet.getByTestId('phone-pick-portfolio')
  const [first, middleName, last] = await rows.locator('[data-pick-main] b').allTextContents()
  const enter = async (target: Locator) => {
    await target.focus()
    await page.keyboard.press('Enter')
  }
  const remove = (name: string) => sheet.getByRole('button', { name: `${name} 지우기` })
  const pickRow = (name: string) => rows.filter({ hasText: name }).locator('[data-pick-main]')
  // The focus moves to 취소 in the next frame: a second 지우기 before that would lose the focus again.
  const removeTwice = async (name: string) => {
    await enter(remove(name))
    await expect(sheet.getByTestId('pick-keep')).toBeFocused()
    await enter(remove(name))
  }
  // Asked, then kept: from 취소 back to the row's 지우기.
  await enter(remove(middleName!))
  await expect(sheet.getByTestId('pick-keep')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(remove(middleName!)).toBeFocused()
  // Removed from the middle: the row after it. Then the last one: the one before it.
  await removeTwice(middleName!)
  await expect(pickRow(last!)).toBeFocused()
  await removeTwice(last!)
  await expect(pickRow(first!)).toBeFocused()
  // Closing gives the focus back to what opened the sheet.
  await page.keyboard.press('Escape')
  await expect(row(page, 'picker')).toBeFocused()
})

test('keeps a row of the picker at its own height at 320 with normal text', async ({ page }) => {
  const sheet = await threePortfolios(page, 320, false)
  const heights = await sheet.getByTestId('phone-pick-portfolio').evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height))
  // Two lines of name and the mark at the most.
  for (const height of heights) expect(height).toBeLessThanOrEqual(90)
  expect(heights.at(-1)).toBeLessThanOrEqual(62)
})

test('says why the result is the last one when the weights do not add to 100', async ({ page }) => {
  const why = '비중 합계가 90%입니다. 100%가 되면 다시 계산합니다.'
  await open(page)
  await row(page, 'weights').click()
  await weights(page).getByTestId('weight-input').first().fill('40')
  await expect(page.getByTestId('phone-held')).toContainText('마지막 결과를 흐리게 표시 중.')
  await expect(page.getByTestId('phone-held')).toContainText(why)
  await chartAbovePanel(page)
  await weights(page).getByRole('button', { name: '닫기' }).click()
  await expect(page.getByTestId('phone-held')).toContainText(why)
})

test('writes the years of the evidence without touching, at 320 and with large text', async ({ page }) => {
  for (const [width, large] of [[402, false], [320, false], [402, true], [320, true]] as const) {
    await page.setViewportSize({ width, height: 874 })
    await open(page)
    if (large) await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await page.getByTestId('phone-actual-share').click()
    const sheet = page.getByTestId('phone-evidence')
    const read = () =>
      sheet.evaluate((root) => {
        const axis = root.querySelector('.timeline__axis')!.getBoundingClientRect()
        const ticks = [...root.querySelectorAll('.timeline__tick')].map((t) => t.getBoundingClientRect()).filter((b) => b.width > 0)
        return {
          touching: ticks.filter((b, i) => i > 0 && b.left < ticks[i - 1]!.right).length,
          shown: ticks.length >= 2,
          outside: ticks.filter((b) => b.left < axis.left - 1 || b.right > axis.right + 1).length,
          under: ticks.filter((b) => b.bottom > axis.bottom + 1).length,
          gap: (root.querySelector('.timeline')!.closest('.rel__block')!.nextElementSibling!.getBoundingClientRect().top - axis.bottom) >= 6,
        }
      })
    await expect.poll(read, `${width}${large ? ' large' : ''}`).toEqual({ touching: 0, shown: true, outside: 0, under: 0, gap: true })
    await expect(sheet).toContainText('생성일 2026-11-05')
    await expect(sheet).not.toContainText('T00:00:00Z')
    await page.keyboard.press('Escape')
  }
})

test('stands the weight between its two buttons and gives the error the row’s width', async ({ page }) => {
  await open(page)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await row(page, 'weights').click()
  const first = weights(page).getByTestId('asset-row').first()
  const offCentre = await first.evaluate((li) => {
    const mid = (el: Element | Range) => {
      const box = el.getBoundingClientRect()
      return box.left + box.width / 2
    }
    const [down, up] = [...li.querySelectorAll('.plab__step > button')] as [Element, Element]
    const signs = [down, up].map((button) => {
      const range = document.createRange()
      range.selectNodeContents(button)
      return Math.abs(mid(range) - mid(button))
    })
    const value = li.querySelector('.field__input')!
    const suffix = li.querySelector('.field__suffix')!.getBoundingClientRect()
    const figure = (value.getBoundingClientRect().left + suffix.right) / 2
    return [...signs, Math.abs(figure - (down.getBoundingClientRect().right + up.getBoundingClientRect().left) / 2)].map((n) => Math.round(n))
  })
  for (const off of offCentre) expect(off).toBeLessThanOrEqual(2)
  await first.getByTestId('weight-input').fill('200')
  const problem = first.locator('.field__problem')
  await expect(problem).toBeVisible()
  const width = (await problem.boundingBox())!.width
  expect(width).toBeGreaterThanOrEqual((await first.boundingBox())!.width - 2)
})

test('keeps only the sum at the foot of the sheet with large text', async ({ page }) => {
  await open(page)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await row(page, 'weights').click()
  const panel = (await weights(page).boundingBox())!
  const sum = (await page.getByTestId('weight-total').boundingBox())!
  expect(sum.y + sum.height).toBeGreaterThanOrEqual(panel.y + panel.height - 40)
  await expect(weights(page).getByTestId('fill-remainder')).not.toBeInViewport()
})

test('reads out the new weight after a step', async ({ page }) => {
  await open(page)
  await row(page, 'weights').click()
  await weights(page).getByRole('button', { name: /^QQQM 비중 1%p 내리기$/ }).click()
  await expect(weights(page).getByTestId('weight-said')).toHaveText('QQQM 49%')
  await expect(weights(page).getByTestId('weight-said')).toHaveAttribute('aria-live', 'polite')
})

for (const size of [PHONE, { width: 1024, height: 768 }])
  test(`the notice's buttons move the focus on at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/#/home')
    await page.waitForSelector('[data-testid="home"], [data-testid="login"], [data-testid="gateway-error"]', { timeout: 20_000 })
    const shared = link((c) => void (c.settings = { ...c.settings, feeBps: 10 }))
    for (const name of ['이전 설정으로 되돌리기', '닫기'] as const) {
      await page.evaluate((hash) => void (window.location.hash = hash), shared)
      await page.evaluate(() => void (window.location.hash = '#/lab'))
      const notice = page.getByTestId('notice').filter({ visible: true })
      const button = notice.getByRole('button', { name })
      await button.focus()
      await page.keyboard.press('Enter')
      await expect(button).toHaveCount(0)
      await expect.poll(() => page.evaluate(() => document.activeElement !== document.body && document.activeElement !== null)).toBe(true)
    }
  })

test('Escape closes the weights after the notice has been undone', async ({ page }) => {
  await page.goto('/#/home')
  await page.waitForSelector('[data-testid="home"], [data-testid="login"], [data-testid="gateway-error"]', { timeout: 20_000 })
  await page.evaluate((hash) => void (window.location.hash = hash), link((c) => void (c.settings = { ...c.settings, feeBps: 10 })))
  await expect(page.getByTestId('notice')).toBeVisible()
  await row(page, 'weights').click()
  await page.getByRole('button', { name: '이전 설정으로 되돌리기' }).click()
  await page.keyboard.press('Escape')
  await expect(weights(page)).toHaveCount(0)
})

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
  const remove = sheet.getByRole('button', { name: 'QQQ 100% 지우기' })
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
  await sheet.getByRole('button', { name: `${mine} 지우기` }).click()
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
  await sheet.getByTestId('phone-pick-portfolio').getByRole('button', { name: /지우기$/ }).click()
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

for (const width of [320, 390]) {
  test(`types a weight from anywhere in its box, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await row(page, 'weights').click()
    const first = weights(page).getByTestId('asset-row').first()
    const field = first.getByTestId('weight-input')
    await field.fill('5')
    await field.blur()
    await arrived(page)
    const box = (await first.locator('.field__box').boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(43.5)
    expect(box.width).toBeGreaterThanOrEqual(43.5)
    const suffix = await middle(first.locator('.field__suffix'))
    const points = {
      '%': suffix,
      left: { x: box.x + 3, y: box.y + box.height / 2 },
      right: { x: box.x + box.width - 3, y: box.y + box.height / 2 },
      top: { x: box.x + box.width / 2, y: box.y + 3 },
      bottom: { x: box.x + box.width / 2, y: box.y + box.height - 3 },
    }
    for (const [name, at] of Object.entries(points)) {
      await field.blur()
      await press(page, at)
      await expect(field, name).toBeFocused()
      // A press beside the figure keeps the whole figure selected: typing replaces it.
      await page.keyboard.type('7')
      await expect(field, name).toHaveValue('7')
      await field.fill('5')
    }
    // Pressing the % while typing does not take the focus away.
    await press(page, suffix)
    await expect(field).toBeFocused()
  })
}

test('gives the evidence its list of sources, line by line', async ({ page }) => {
  // The synthetic data's segments carry no note: one is given here.
  const { dataset } = buildFixture()
  const data = dataset as unknown as Dataset
  data.assets.QQQM!.segments[0]!.note = '합성 픽스처의 구간 주석'
  await page.route('**/data/dataset.json', (route) => route.fulfill({ json: data }))
  await open(page)
  await page.getByTestId('phone-actual-share').click()
  const list = page.getByTestId('source-list')
  await expect(list).toHaveCSS('display', 'grid')
  await expect(list).toHaveCSS('row-gap', '8px')
  await expect(list).toHaveCSS('list-style-type', 'none')
  await expect(list).toHaveCSS('font-size', '15px')
  await expect(list.locator('.rel__source-note').first()).toHaveCSS('display', 'block')
})

for (const width of [320, 390]) {
  test(`gives the message of a refused weight its own room with large text, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await row(page, 'weights').click()
    const rows = weights(page).getByTestId('asset-row')
    await rows.first().getByTestId('weight-input').fill('200')
    const problem = rows.first().locator('.field__problem')
    await expect(problem).toBeVisible()
    const message = (await problem.boundingBox())!
    const next = (await rows.nth(1).locator('.plab__asset').boundingBox())!
    expect(next.y, `${width}`).toBeGreaterThanOrEqual(message.y + message.height - 0.5)
    expect(message.width).toBeGreaterThanOrEqual((await rows.first().boundingBox())!.width - 2)
  })
}

/** Every date and every percentage with a decimal on screen under `scope` that takes more than one line, or runs out of it. */
const brokenFigures = (scope: Locator) =>
  scope.evaluate((root) => {
    const out: string[] = []
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const edge = root.getBoundingClientRect()
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      // What is folded away, or only a screen reader is told, has no lines to keep.
      if (node.parentElement!.closest('.visually-hidden') || !node.parentElement!.checkVisibility()) continue
      // The figure may be all of its node or part of a sentence.
      for (const match of (node.textContent ?? '').matchAll(/\d{4}-\d{2}-\d{2}|\d+\.\d+%/g)) {
        const range = document.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        const boxes = [...range.getClientRects()].filter((b) => b.width > 0)
        if (boxes.length === 0) continue
        const lines = new Set(boxes.map((b) => Math.round(b.top)))
        if (lines.size > 1 || boxes.some((b) => b.right > edge.right + 1)) out.push(`${match[0]} in "${(node.textContent ?? '').slice(0, 40)}"`)
      }
    }
    return out
  })

for (const [width, size] of [[320, 100], [390, 100], [320, 200], [390, 200]] as const) {
  test(`keeps dates and percentages whole at ${width}, with text at ${size}%`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await page.addStyleTag({ content: `html { font-size: ${size}% }` })
    // What the chart keeps folded, and the conditions, write dates too.
    await page.getByTestId('display-charts').locator('summary').click()
    expect(await brokenFigures(page.getByTestId('lab'))).toEqual([])
    await row(page, 'conditions').click()
    await arrived(page)
    expect(await brokenFigures(page.getByTestId('phone-conditions'))).toEqual([])
    await page.keyboard.press('Escape')
    await page.getByTestId('phone-actual-share').click()
    const sheet = page.getByTestId('phone-evidence')
    await expect(sheet.getByTestId('asset-evidence')).toBeVisible()
    await arrived(page)
    expect(await brokenFigures(sheet)).toEqual([])
    expect(await overflowOffenders(page)).toEqual([])
  })
}

for (const width of [320, 390]) {
  test(`does not cut the words in the bars of the evidence with large text, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await page.getByTestId('phone-actual-share').click()
    const sheet = page.getByTestId('phone-evidence')
    await expect(sheet.getByTestId('asset-evidence')).toBeVisible()
    await arrived(page)
    const cut = await sheet.evaluate((root) =>
      [...root.querySelectorAll('.timeline__seg .lv__label, .level-bar__seg .lv__label')]
        .map((label) => {
          const bar = label.closest('.timeline__seg, .level-bar__seg')!.getBoundingClientRect()
          // The letters, not the label's box: its line is set in px and stays short while they grow.
          const range = document.createRange()
          range.selectNodeContents(label)
          const box = range.getBoundingClientRect()
          return box.top < bar.top - 0.5 || box.bottom > bar.bottom + 0.5 ? `${label.textContent} ${Math.round(box.height)} in ${Math.round(bar.height)}` : null
        })
        .filter(Boolean),
    )
    expect(cut).toEqual([])
  })
}

test('moves the focus to something that stays when undo takes the card of no result away', async ({ page }) => {
  await page.goto('/#/home')
  await page.waitForSelector('[data-testid="home"], [data-testid="login"], [data-testid="gateway-error"]', { timeout: 20_000 })
  // A shared configuration whose weights do not add to 100: no result, and a notice that can be undone.
  await page.evaluate((hash) => void (window.location.hash = hash), link((c) => void (c.portfolios[0]!.assets[0]!.weight = 40)))
  await page.evaluate(() => void (window.location.hash = '#/lab'))
  await expect(page.getByTestId('phone-no-result')).toBeVisible()
  const undo = page.getByTestId('notice').filter({ visible: true }).getByRole('button', { name: '이전 설정으로 되돌리기' })
  await undo.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('phone-final')).toBeVisible()
  await expect(page.getByTestId('phone-no-result')).toHaveCount(0)
  // The weights card stays, with or without a result.
  await expect(row(page, 'weights')).toBeFocused()
})

test('writes the day the data was made as it was in Korea', async ({ page }) => {
  // 08:00 of the next day in Seoul. The app reads the two files as one generation.
  const generatedAt = '2026-11-04T23:00:00+00:00'
  const fixture = buildFixture()
  await page.route('**/data/manifest.json', (route) => route.fulfill({ json: { ...fixture.manifest, generatedAt } }))
  await page.route('**/data/dataset.json', (route) => route.fulfill({ json: { ...(fixture.dataset as object), generatedAt } }))
  await open(page)
  await page.getByTestId('phone-actual-share').click()
  await expect(page.getByTestId('phone-evidence')).toContainText('생성일 2026-11-05')
})

test('shows the warning of old data as the same card on every tab', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-20T03:00:00Z'))
  const looks: string[][] = []
  for (const [hash, id] of [
    ['#/lab', 'lab'],
    ['#/market', 'phone-market-list'],
    ['#/forecast', 'forecast'],
  ] as const) {
    await page.goto(`/${hash}`)
    await expect(page.getByTestId(id)).toBeVisible({ timeout: 20_000 })
    const warning = page.getByTestId('stale-data-warning').filter({ visible: true })
    await expect(warning).toContainText('일 전 것입니다')
    looks.push(
      await warning.evaluate((el) => {
        const style = getComputedStyle(el)
        const icon = el.querySelector('.status-icon')!.getBoundingClientRect()
        return [style.backgroundColor, style.borderTopLeftRadius, style.paddingTop, style.paddingLeft, `${icon.width}x${icon.height}`, getComputedStyle(el.querySelector('.status-icon')!).borderTopLeftRadius]
      }),
    )
  }
  expect(looks[0]!.slice(1)).toEqual(['20px', '16px', '16px', '40x40', '50%'])
  expect(looks[0]![0]).not.toBe('rgba(0, 0, 0, 0)')
  for (const look of looks) expect(look).toEqual(looks[0])
})

test('offers the reload of new data as a button of the kit, in a card with its mark', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-06T12:00:00Z') })
  let reads = 0
  await page.route('**/data/manifest.json', async (route) => {
    const { readFileSync } = (globalThis as any).process.getBuiltinModule('node:fs')
    const manifest = JSON.parse(readFileSync(`${(globalThis as any).process.env.PBL_E2E_FIXTURE_DIR}/manifest.json`, 'utf8'))
    reads += 1
    await route.fulfill({ json: reads === 1 ? manifest : { ...manifest, generatedAt: new Date(Date.parse(manifest.generatedAt) + 86_400_000).toISOString() } })
  })
  await open(page)
  await page.clock.fastForward(60_000)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const notice = page.getByTestId('new-data-notice')
  await expect(notice).toBeVisible()
  const button = notice.getByRole('button', { name: '다시 불러오기' })
  const box = (await button.boundingBox())!
  const card = (await notice.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(50)
  expect(box.width).toBeGreaterThanOrEqual(card.width - 34)
  await expect(notice).toHaveCSS('border-top-left-radius', '20px')
  const mark = await notice.evaluate((el) => {
    const style = getComputedStyle(el, '::before')
    return [style.width, style.height, style.borderTopLeftRadius]
  })
  expect(mark).toEqual(['40px', '40px', '50%'])
})

/** The weights sheet at a place where `target` is clear of the sum at its foot. */
async function clear(target: Locator): Promise<{ x: number; y: number }> {
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  return middle(target)
}

for (const width of [390, 320]) {
  for (const [typed, why] of [
    ['200', '100 이하여야 합니다.'],
    ['', '숫자를 입력하세요.'],
  ] as const)
    test(`keeps the room of the refused weight "${typed}" through two presses on the next row, at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await open(page)
      await row(page, 'weights').click()
      await arrived(page)
      const rows = weights(page).getByTestId('asset-row')
      const values = () => rows.getByTestId('weight-input').evaluateAll((inputs) => inputs.map((i) => (i as HTMLInputElement).value))
      const field = rows.nth(1).getByTestId('weight-input')
      await field.fill(typed)
      const message = rows.nth(1).locator('.field__problem')
      await expect(message).toContainText(why)
      const up = rows.nth(2).getByRole('button', { name: 'SGOV 비중 1%p 올리기' })
      const at = await clear(up)
      await press(page, at)
      await press(page, at)
      await expect.poll(values).toEqual(['50', '25', '17', '10'])
      expect(await middle(up)).toEqual(at)
      // The field shows the last good value again, and the words that say why stay.
      await expect(message).toContainText(`${why} 계산에 쓰는 값: 25.`)
      await expect(field).toHaveAttribute('aria-invalid', 'false')
    })

  test(`does not move the row under a mouse that is down, with a refused weight above, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await row(page, 'weights').click()
    await arrived(page)
    const rows = weights(page).getByTestId('asset-row')
    const field = rows.nth(1).getByTestId('weight-input')
    await field.fill('200')
    await expect(rows.nth(1).locator('.field__problem')).toBeVisible()
    const up = rows.nth(2).getByRole('button', { name: 'SGOV 비중 1%p 올리기' })
    const at = await clear(up)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.waitForTimeout(300)
    expect(await middle(up)).toEqual(at)
    await page.mouse.up()
    await expect(rows.nth(2).getByTestId('weight-input')).toHaveValue('16')
    expect(await middle(up)).toEqual(at)
  })
}

test('drops the words about a refused weight when that field is typed right, or the sheet closes', async ({ page }) => {
  await open(page)
  await row(page, 'weights').click()
  const rows = weights(page).getByTestId('asset-row')
  const field = rows.nth(1).getByTestId('weight-input')
  const message = rows.nth(1).locator('.field__problem')
  await field.fill('200')
  // Elsewhere: another field, the button that shares out the rest. The words stay.
  await rows.nth(0).getByTestId('weight-input').fill('40')
  await weights(page).getByTestId('fill-remainder').click()
  await expect(message).toContainText('100 이하여야 합니다.')
  // Back in the field and away without typing.
  await field.focus()
  await field.blur()
  await expect(message).toContainText('100 이하여야 합니다.')
  // Another figure than the one the share-out left there, so that it is an input.
  await field.fill('20')
  await expect(message).toHaveCount(0)
  await field.fill('200')
  await field.blur()
  await weights(page).getByRole('button', { name: '닫기' }).click()
  await row(page, 'weights').click()
  await expect(weights(page).locator('.field__problem')).toHaveCount(0)
})

for (const width of [390, 320])
  test(`lays the "?" sheets of the evidence over the foot of the window, also where a container holds them in, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await page.getByTestId('phone-actual-share').click()
    const evidence = page.getByTestId('phone-evidence')
    await expect(evidence).toBeVisible()
    await arrived(page)
    const marks = evidence.locator('.tip__btn')
    const count = await marks.count()
    expect(count).toBeGreaterThanOrEqual(2)
    for (let i = 0; i < count; i++) {
      await marks.nth(i).click()
      const sheet = evidence.locator('.tip__pop')
      await expect(sheet).toBeVisible()
      // Before iOS 18 a size container also contained layout, and a fixed box stayed inside it: the same is asked for here.
      await sheet.evaluate((el) => {
        for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).containerType !== 'normal') up.style.contain = 'layout'
      })
      await arrived(page)
      const box = (await sheet.boundingBox())!
      expect([Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)], `"?" ${i + 1}`).toEqual([0, width, 844])
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
    }
  })

/** Old data on the screen, and newer data found while it is up. */
async function bothNotices(page: Page): Promise<void> {
  await page.clock.install({ time: new Date('2026-11-20T03:00:00Z') })
  let reads = 0
  await page.route('**/data/manifest.json', async (route) => {
    const { readFileSync } = (globalThis as any).process.getBuiltinModule('node:fs')
    const manifest = JSON.parse(readFileSync(`${(globalThis as any).process.env.PBL_E2E_FIXTURE_DIR}/manifest.json`, 'utf8'))
    reads += 1
    await route.fulfill({ json: reads === 1 ? manifest : { ...manifest, generatedAt: new Date(Date.parse(manifest.generatedAt) + 86_400_000).toISOString() } })
  })
  await open(page)
  await page.clock.fastForward(60_000)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

test('keeps the chart and its years above the weights with both notices of the data, at 390', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await recordCanvasText(page)
  await bothNotices(page)
  const stale = page.getByTestId('stale-data-warning')
  const fresh = page.getByTestId('new-data-notice')
  await expect(stale).toBeVisible()
  await expect(fresh).toBeVisible()
  await row(page, 'weights').click()
  await arrived(page)
  for (const card of [stale, fresh]) expect((await card.boundingBox())!.height).toBeLessThanOrEqual(56)
  await expect(stale.locator('.status-icon')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const button = (await fresh.getByRole('button', { name: '다시 불러오기' }).boundingBox())!
  const words = (await fresh.getByRole('status').boundingBox())!
  // Beside the words, not under them, and still a finger's height.
  expect(button.x).toBeGreaterThanOrEqual(words.x + words.width)
  expect(button.height).toBeGreaterThanOrEqual(43.5)
  const years = () =>
    canvas(page).evaluate((el) => {
      const top = el.getBoundingClientRect().top
      const drawn = (window as unknown as { canvasText(c: HTMLCanvasElement): [string, number][] }).canvasText(el as HTMLCanvasElement)
      return drawn.filter(([text]) => /^\d{4}$/.test(text)).map(([, y]) => top + y)
    })
  await expect.poll(async () => (await years()).length).toBeGreaterThanOrEqual(2)
  await expect
    .poll(async () => {
      const panel = (await weights(page).boundingBox())!.y
      // The words are centred on their line: half of one is under it.
      return Math.max(...(await years())) + 8 - panel
    })
    .toBeLessThanOrEqual(0)
})

/** Old data, newer data and a notice of what a shared link changed, all on the screen at once. */
async function threeNotices(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 })
  await recordCanvasText(page)
  await bothNotices(page)
  await page.evaluate((hash) => void (window.location.hash = hash), link((c) => void (c.settings = { ...c.settings, feeBps: 10 })))
  for (const id of ['notice', 'stale-data-warning', 'new-data-notice']) await expect(page.getByTestId(id).filter({ visible: true })).toBeVisible()
  await settled(page)
}

const name = (part: Locator): Promise<string> => part.evaluate((el) => el.getAttribute('data-testid') ?? el.className)

/** What is said of the result stands above the weights, in this order from the top: the figure, then each of `said`, then
 * the chart with its years. The notices start after the chart. */
async function standsAboveWeights(page: Page, said: Locator[]): Promise<void> {
  await expect.poll(async () => (await yearsUnder(page)).count).toBeGreaterThanOrEqual(2)
  await expect
    .poll(async () => {
      const wrong: string[] = []
      const panel = (await weights(page).boundingBox())!.y
      let above = 0
      for (const part of [page.getByTestId('phone-final'), ...said]) {
        const box = (await part.boundingBox())!
        if (box.y < above - 1) wrong.push(`${await name(part)} starts ${above - box.y}px before what is over it ends`)
        above = box.y + box.height
        if (above > panel + 1) wrong.push(`${await name(part)} reaches ${above - panel}px under the panel`)
      }
      const chart = (await page.locator('.plab__chartcard').boundingBox())!
      if (chart.y < above - 1) wrong.push('the chart starts over what is said')
      const years = (await yearsUnder(page)).over
      if (years > 0) wrong.push(`the years reach ${years}px under the panel`)
      for (const id of ['notice', 'stale-data-warning', 'new-data-notice']) {
        const notice = (await page.getByTestId(id).filter({ visible: true }).boundingBox())!
        if (notice.y < chart.y + chart.height - 1) wrong.push(`${id} stands before the chart`)
      }
      return wrong
    })
    .toEqual([])
}

test('keeps the figures and the chart above the weights with three notices at once, at 390', async ({ page }) => {
  await threeNotices(page)
  await row(page, 'weights').click()
  await arrived(page)
  await standsAboveWeights(page, [page.getByTestId('phone-mini-stats')])
  // A weight that no longer adds to 100: why the result is dimmed takes the place of the two figures.
  await weights(page).getByTestId('weight-input').first().fill('40')
  await standsAboveWeights(page, [page.getByTestId('phone-held')])
})

test('keeps why the engine failed above the weights with three notices at once, at 390', async ({ page }) => {
  // The worker answers as it is until the page says to fail: the last result stays, with the error beside it.
  await page.addInitScript(() => {
    const Real = window.Worker
    window.Worker = class extends Real {
      postMessage(message: any, transfer?: any): void {
        if ((window as any).failRuns && (message.type === 'run' || message.type === 'compare')) {
          setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: { type: 'error', id: message.id, message: '엔진이 이 조합을 계산하지 못했습니다.' } })), 0)
          return
        }
        super.postMessage(message, transfer)
      }
    }
  })
  await threeNotices(page)
  await row(page, 'weights').click()
  await arrived(page)
  await weights(page).getByTestId('weight-input').first().fill('40')
  await page.evaluate(() => void ((window as any).failRuns = true))
  await weights(page).getByTestId('fill-remainder').click()
  const error = page.getByTestId('phone-lab-error')
  await expect(error).toBeVisible()
  await standsAboveWeights(page, [page.locator('.plab__about'), error])
})

test('keeps why there is no result above the weights, before the notices, at 390', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // A shared configuration whose weights do not add to 100: nothing to show, and a notice of what it changed.
  await open(page)
  await page.evaluate((hash) => void (window.location.hash = hash), link((c) => void ((c.settings = { ...c.settings, feeBps: 10 }), (c.portfolios[0]!.assets[0]!.weight = 40))))
  const none = page.getByTestId('phone-no-result')
  await none.getByRole('button', { name: '비중 고치기' }).click()
  await arrived(page)
  const card = (await none.boundingBox())!
  expect(card.y + card.height).toBeLessThanOrEqual((await weights(page).boundingBox())!.y)
  expect((await page.getByTestId('notice').filter({ visible: true }).boundingBox())!.y).toBeGreaterThanOrEqual(card.y + card.height - 1)
})

/** How many years the chart wrote, and how far the lowest reaches under the panel's top. */
async function yearsUnder(page: Page): Promise<{ count: number; over: number }> {
  const at = await canvas(page).evaluate((el) => {
    const top = el.getBoundingClientRect().top
    const drawn = (window as unknown as { canvasText(c: HTMLCanvasElement): [string, number][] }).canvasText(el as HTMLCanvasElement)
    return drawn.filter(([text]) => /^\d{4}$/.test(text)).map(([, y]) => top + y)
  })
  return { count: at.length, over: Math.max(...at) + 8 - (await weights(page).boundingBox())!.y }
}

for (const width of [320, 390])
  test(`lets the reload go under its words in the one-line notice with large text, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = '200%')))
    await bothNotices(page)
    await row(page, 'weights').click()
    await arrived(page)
    const fresh = page.getByTestId('new-data-notice')
    const words = (await fresh.getByRole('status').boundingBox())!
    const button = (await fresh.getByRole('button').boundingBox())!
    // Room for a word and not a column of letters, and the button clear of it.
    expect(words.width).toBeGreaterThanOrEqual(150)
    expect(button.y >= words.y + words.height - 0.5 || button.x >= words.x + words.width - 0.5).toBe(true)
    expect(await overflowOffenders(page)).toEqual([])
  })

for (const width of [390, 320])
  test(`gives the run notice the round mark of the other notices, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/#/home')
    await page.waitForSelector('[data-testid="home"], [data-testid="login"], [data-testid="gateway-error"]', { timeout: 20_000 })
    await page.evaluate((hash) => void (window.location.hash = hash), link((c) => void (c.settings = { ...c.settings, feeBps: 10 })))
    const notice = page.getByTestId('notice').filter({ visible: true })
    await expect(notice).toBeVisible()
    const icon = notice.locator('.status-icon')
    expect(await icon.evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height])).toEqual([40, 40])
    await expect(icon).toHaveCSS('border-top-left-radius', '50%')
    await expect(icon).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    expect(await overflowOffenders(page)).toEqual([])
    // While the weights are open it is one line without the circle, like the others.
    await row(page, 'weights').click()
    await expect.poll(() => icon.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(24)
    expect(await overflowOffenders(page)).toEqual([])
  })

test('says that a portfolio was removed, in a place that was there before', async ({ page }) => {
  const sheet = await threePortfolios(page, 390, false)
  const said = sheet.getByRole('status')
  await expect(said).toHaveCount(1)
  await expect(said).toHaveText('')
  const names = await sheet.getByTestId('phone-pick-portfolio').locator('[data-pick-main] b').allTextContents()
  for (const name of names.slice(0, 2)) {
    await sheet.getByRole('button', { name: `${name} 지우기` }).click()
    await sheet.getByRole('button', { name: `${name} 지우기` }).click()
    await expect(said).toHaveText(`${name} 지웠습니다.`)
  }
})
