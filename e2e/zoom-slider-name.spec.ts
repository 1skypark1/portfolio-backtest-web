// The zoom slider's visible name (#56). Where a chart draws a slider (연도별 수익률 with more than twelve years, the market detail
// chart), the name sits in the slider's row on its left without touching it, and the explanation behind "?" calls the slider by that
// same text. The pinned growth and drawdown charts draw no slider: no name, and their explanations say only what does work there,
// which this checks with a mouse at 1440 and a touch screen at 402.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { ZOOM_SLIDER, ZOOM_SLIDER_NAME } from '../src/components/charts/chartBase'

const pop = (page: Page): Locator => page.locator('.tip__pop')

async function openLab(page: Page): Promise<void> {
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
}

async function openPanel(page: Page, key: 'cond' | 'res'): Promise<void> {
  const button = page.locator(`.panelbar [data-p="${key}"]`)
  if (await button.isVisible()) await button.click()
}

async function openAnnual(page: Page): Promise<Locator> {
  await openPanel(page, 'res')
  const chart = page.getByTestId('chart-annual')
  await chart.scrollIntoViewIfNeeded()
  await expect(chart.locator('canvas').first()).toBeVisible({ timeout: 20_000 })
  return chart
}

async function openMarket(page: Page): Promise<Locator> {
  await page.goto('/#/market')
  const phone = page.viewportSize()!.width < 768
  await expect(page.getByTestId(phone ? 'phone-market-list' : 'market-table')).toBeVisible({ timeout: 20_000 })
  await (phone ? page.getByTestId('phone-market-row-KOSPI').getByRole('button') : page.getByTestId('market-row-KOSPI')).click()
  const chart = page.getByTestId('market-detail-chart')
  await expect(chart.locator('canvas').first()).toBeVisible({ timeout: 20_000 })
  await chart.scrollIntoViewIfNeeded()
  return chart
}

/** The name is drawn, reads as the constant, and sits in the slider's row left of the slider: clear of it and of the axis labels above. */
async function nameBesideSlider(chart: Locator): Promise<void> {
  const name = chart.getByTestId('zoom-slider-name')
  await expect(name).toBeVisible()
  await expect(name).toHaveText(ZOOM_SLIDER_NAME)
  // Its accessible name is the text on the screen.
  await expect(chart.getByText(ZOOM_SLIDER_NAME, { exact: true })).toBeVisible()
  const canvas = (await chart.locator('.chart-frame__canvas').boundingBox())!
  const box = (await name.boundingBox())!
  const bottom = canvas.y + canvas.height
  expect(box.x).toBeGreaterThanOrEqual(canvas.x)
  // The slider's handle is drawn across its edge, a few px either side; keep clear of it.
  expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + ZOOM_SLIDER.left - 4)
  expect(box.y).toBeGreaterThanOrEqual(bottom - ZOOM_SLIDER.bottom - ZOOM_SLIDER.height - 0.5)
  expect(box.y + box.height).toBeLessThanOrEqual(bottom - ZOOM_SLIDER.bottom + 0.5)
}

/** Opens the chart's "?", checks `sentence`, and checks that the slider is named in quotes exactly as the screen shows it. */
async function explanationNamesSlider(page: Page, tip: string, sentence: string): Promise<void> {
  await page.getByRole('button', { name: tip, exact: true }).click()
  await expect(pop(page)).toContainText(sentence)
  const quoted = /“([^”]+)”의 양 끝/.exec(await pop(page).innerText())?.[1]
  expect(quoted).toBe(ZOOM_SLIDER_NAME)
  await page.keyboard.press('Escape')
}

/** The centre of the slider's handle at `edge` of the full range, scrolled into view (1440's results area is shorter than a chart). */
async function handle(chart: Locator, edge: 'start' | 'end'): Promise<{ x: number; y: number }> {
  await chart.getByTestId('zoom-slider-name').scrollIntoViewIfNeeded()
  const canvas = (await chart.locator('.chart-frame__canvas').boundingBox())!
  return {
    x: edge === 'start' ? canvas.x + ZOOM_SLIDER.left : canvas.x + canvas.width - ZOOM_SLIDER.right,
    y: canvas.y + canvas.height - ZOOM_SLIDER.bottom - ZOOM_SLIDER.height / 2,
  }
}

async function mouseDrag(page: Page, from: { x: number; y: number }, dx: number): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y, { steps: 10 })
  await page.mouse.up()
}

async function touchDrag(page: Page, from: { x: number; y: number }, dx: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (dx * i) / 10, y: from.y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

/** Shows one of the pinned charts: the phone's two statistics (#161), or the wide lab's switch. */
async function showChart(page: Page, kind: 'growth' | 'drawdown', phone: boolean): Promise<void> {
  if (phone) await page.getByTestId(kind === 'growth' ? 'phone-chart-growth' : 'phone-chart-drawdown').tap()
  else await page.getByTestId('chart-switch').getByRole('radio', { name: kind === 'growth' ? '성장' : '낙폭' }).click({ force: true })
}

/** A tap on a touch screen, a click with a mouse. The radio input is visually hidden under its label, hence `force`. */
async function press(target: Locator, touch: boolean): Promise<void> {
  if (touch) await target.tap({ force: true })
  else await target.click({ force: true })
}

// A phone has the pinned charts but not the annual one (#161), which a touch screen still meets on an iPad.
const SCREENS = [
  { name: 'phone 402, touch', use: { viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true }, touch: true, phone: true, annual: false, pinned: true },
  { name: 'iPad 820, touch', use: { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true }, touch: true, phone: false, annual: true, pinned: false },
  { name: 'desktop 1440, mouse', use: { viewport: { width: 1440, height: 900 } }, touch: false, phone: false, annual: true, pinned: true },
] as const

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    test.use(screen.use)
    const drag = screen.touch ? touchDrag : mouseDrag

    if (screen.annual) {
      test('the annual chart names its slider, and its explanation calls the slider by that name', async ({ page }) => {
        await openLab(page)
        const chart = await openAnnual(page)
        await nameBesideSlider(chart)
        await explanationNamesSlider(page, '연도별 수익률 설명', `“${ZOOM_SLIDER_NAME}”의 양 끝을 끌어 보이는 연도를 고릅니다.`)
        // Dragging an end changes the years drawn, seen in the axis labels and the slider at the foot of the canvas. Each picture is
        // scrolled to the same place first and clipped from the page: a picture of the element scrolls by itself, which leaves a
        // point found earlier beside the slider and puts a different part of the chart under the pinned display (friction log F60).
        // The pointer is off the canvas and the chart at rest, so neither a hover nor its fading out is what differs.
        const canvas = chart.locator('canvas').first()
        const foot = async () => {
          await canvas.evaluate((el) => el.scrollIntoView({ block: 'end' }))
          const box = (await canvas.boundingBox())!
          return page.screenshot({ clip: { x: box.x, y: box.y + box.height - 120, width: box.width, height: 120 } })
        }
        const atRest = async () => {
          if (!screen.touch) await page.mouse.move(0, 0)
          await page.waitForTimeout(400)
          let last = await foot()
          await expect
            .poll(async () => {
              const previous = last
              last = await foot()
              return previous.equals(last)
            })
            .toBe(true)
          return last
        }
        const before = await atRest()
        await drag(page, await handle(chart, 'end'), -80)
        expect(before.equals(await atRest())).toBe(false)
      })

      test('the annual chart with twelve years or fewer has no slider, no name and no sentence about it', async ({ page }) => {
        await openLab(page)
        await openPanel(page, 'cond')
        await page.getByTestId('period-presets').getByRole('radio', { name: '2008년부터' }).check({ force: true })
        await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
        const chart = await openAnnual(page)
        await expect(chart.getByTestId('zoom-slider-name')).toHaveCount(0)
        await page.getByRole('button', { name: '연도별 수익률 설명', exact: true }).click()
        await expect(pop(page)).toContainText('달력연도별 수익률입니다.')
        await expect(pop(page)).not.toContainText(ZOOM_SLIDER_NAME)
      })
    }

    test('the market detail chart names its slider, and dragging an end of it zooms', async ({ page }) => {
      test.skip(screen.phone, 'the phone graph has no slider: e2e/phone-market.spec.ts')
      const chart = await openMarket(page)
      await nameBesideSlider(chart)
      await explanationNamesSlider(page, '코스피 종가 설명', `“${ZOOM_SLIDER_NAME}”의 양 끝을 끌어 확대합니다.`)
      await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
      await drag(page, await handle(chart, 'start'), 120)
      await expect(chart.getByTestId('zoom-reset')).toBeVisible()
    })

    if (screen.pinned) {
      test('the pinned charts draw no slider and name none', async ({ page }) => {
        await openLab(page)
        for (const kind of ['growth', 'drawdown'] as const) {
          if (screen.touch) await showChart(page, kind, screen.phone)
          const chart = page.getByTestId(`chart-${kind}`)
          await expect(chart.locator('canvas').first()).toBeVisible()
          await expect(chart.getByTestId('zoom-slider-name')).toHaveCount(0)
          await chart.locator('details.chart-frame__more summary').click()
          const text = await chart.locator('details.chart-frame__more').innerText()
          expect(text).not.toContain(ZOOM_SLIDER_NAME)
          expect(text).not.toContain('막대')
        }
      })

      test('the pinned growth chart says only what this screen does, and each of it works', async ({ page }) => {
        await openLab(page)
        const chart = page.getByTestId('chart-growth')
        await chart.locator('details.chart-frame__more summary').click()
        const more = chart.locator('details.chart-frame__more')
        await expect(more).toContainText(
          screen.touch ? '그래프를 끌면 구간을 옮기고, 차트의 기간 버튼으로 확대합니다.' : '그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌리거나 차트의 기간 버튼으로 확대합니다.',
        )
        const canvas = chart.locator('canvas').first()
        if (!screen.touch) {
          // Ctrl and the wheel zoom.
          const box = (await canvas.boundingBox())!
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await page.keyboard.down('Control')
          await page.mouse.wheel(0, -400)
          await page.keyboard.up('Control')
          await expect(chart.getByTestId('zoom-reset')).toBeVisible()
          await chart.getByTestId('zoom-reset').click()
          await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
        }
        // The chart's period buttons zoom.
        const period = chart.getByRole('radio', { name: '2000–2002' })
        await press(period, screen.touch)
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
        await expect(period).toBeChecked()
        // Dragging the graph moves the range: the period no longer matches the button.
        await canvas.scrollIntoViewIfNeeded()
        const box = (await canvas.boundingBox())!
        await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, -120)
        await expect(period).not.toBeChecked()
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
      })

      test('the pinned growth chart without period buttons says only what still works there', async ({ page }) => {
        // 최근 3년 of the fixture (2012–2014) covers none of the history windows, so the chart has no period buttons.
        await openLab(page)
        await openPanel(page, 'cond')
        if (screen.phone) await page.getByTestId('phone-row-conditions').getByRole('button').click()
        // Not forced on a phone: the sheet is still sliding up, and the press waits for it.
        await page.getByTestId('period-presets').getByRole('radio', { name: '최근 3년' }).check({ force: !screen.phone })
        if (screen.phone) await page.getByTestId('phone-conditions').getByRole('button', { name: '닫기' }).click()
        await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
        const chart = page.getByTestId('chart-growth')
        await chart.locator('details.chart-frame__more summary').click()
        const more = chart.locator('details.chart-frame__more')
        await expect(more).toContainText('같은 시작일·같은 초기금으로 시작했을 때 날짜별 평가액입니다.')
        await expect(chart.getByRole('group', { name: '기간 확대' })).toHaveCount(0)
        if (screen.touch) {
          // No zoom it can name, and dragging the full range moves nothing: no sentence about either.
          await expect(more).not.toContainText('끌면')
          await expect(more).not.toContainText('확대')
          return
        }
        await expect(more).toContainText('그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌려 확대합니다.')
        const canvas = chart.locator('canvas').first()
        await canvas.scrollIntoViewIfNeeded()
        const box = (await canvas.boundingBox())!
        const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await page.mouse.move(centre.x, centre.y)
        await page.keyboard.down('Control')
        await page.mouse.wheel(0, -400)
        await page.keyboard.up('Control')
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
        // Pictures with the pointer off the canvas, so a tooltip or crosshair is not what differs.
        const away = async (): Promise<void> => page.mouse.move(box.x + box.width / 2, box.y - 40)
        await away()
        await page.waitForTimeout(400)
        const zoomed = await canvas.screenshot()
        await expect.poll(async () => zoomed.equals(await canvas.screenshot())).toBe(true)
        await mouseDrag(page, centre, -120)
        await away()
        await expect.poll(async () => zoomed.equals(await canvas.screenshot())).toBe(false)
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
      })

      test('the pinned drawdown chart\'s period buttons zoom, as its explanation says', async ({ page }) => {
        await openLab(page)
        if (screen.touch) await showChart(page, 'drawdown', screen.phone)
        const chart = page.getByTestId('chart-drawdown')
        await chart.locator('details.chart-frame__more summary').click()
        await expect(chart.locator('details.chart-frame__more')).toContainText('차트의 기간 버튼은 확대만 하며')
        await press(chart.getByRole('radio', { name: '2000–2002' }), screen.touch)
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
      })
    }
  })
}
