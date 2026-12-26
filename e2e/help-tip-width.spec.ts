// How wide an open "?" popover is (#59): up to 340px, up to 480px from an app width of 1024, the phone sheet as before below 768. Whatever the
// width, the box is whole on the screen, a "?" near either edge included. Judged by boxes, on the lab, the market and the account screens
// (the fake gateway, synthetic examples), with a mouse and with a touch screen (a device emulation: `pointer: coarse`).

import type { Locator, Page } from '@playwright/test'
import { freshGateway, useGateway } from './fixtures/account/gateway'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test, goTab } from './fixtures'

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

async function start(page: Page): Promise<void> {
  const gw = freshGateway()
  gw.plan = clone(examples.plansNone)
  // An untracked holding has a "?" that opens leftwards (`align="end"`), here in the middle of the screen, not at its right edge.
  const base = gw.account.positions[0]
  gw.account.positions = [base, { ...base, symbol: 'CCC', band: 'untracked', targetPct: 0, lowerPct: 0, upperPct: 0, weightPct: 0 }]
  await useGateway(page, gw)
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
}

/** Monthly rebalancing, so the weights "?" says its longest text, and the results panel when the panels are tabs. */
async function monthlyResults(page: Page): Promise<void> {
  const cond = page.locator('.panelbar [data-p="cond"]')
  if (await cond.isVisible()) await cond.click()
  await page.getByTestId('rebalance-controls').locator('select').first().selectOption('monthly')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 20_000 })
  const res = page.locator('.panelbar [data-p="res"]')
  if (await res.isVisible()) await res.click()
}

const pop = (page: Page): Locator => page.locator('.tip__pop')

/** Opens a "?" the way the screen's input does, and returns the box of its popover. */
async function open(page: Page, tip: Locator, touch: boolean): Promise<{ x: number; y: number; width: number; height: number }> {
  await tip.scrollIntoViewIfNeeded()
  if (touch) await tip.tap()
  else await tip.click()
  await expect(pop(page)).toBeVisible()
  return (await pop(page).boundingBox())!
}

async function close(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(pop(page)).toHaveCount(0)
}

/** Each corner of the open box (6px in, inside its rounded corner) is drawn by the box itself: no scroll area clips it and nothing is over it (a box inside the viewport can still be cut by an area). */
const cornersShown = (page: Page): Promise<boolean> =>
  pop(page).evaluate((box) => {
    const { left, right, top, bottom } = box.getBoundingClientRect()
    const points: Array<[number, number]> = [[left + 6, top + 6], [right - 6, top + 6], [left + 6, bottom - 6], [right - 6, bottom - 6]]
    return points.every(([x, y]) => box.contains(document.elementFromPoint(x, y)))
  })

/** The explanation's paragraphs show all of it, without a scrollbar of their own. */
const bodyScrolls = (page: Page): Promise<boolean> => pop(page).locator('.tip__body').evaluate((el) => el.scrollHeight > el.clientHeight + 1)

const MOUSE_AND_TOUCH = [false, true]
const NAME = (touch: boolean): string => (touch ? 'touch' : 'mouse')

for (const touch of MOUSE_AND_TOUCH) {
  for (const [width, height] of [[1440, 900], [1024, 768]] as const) {
    test.describe(`${width}×${height}, ${NAME(touch)}`, () => {
      test.use({ viewport: { width, height }, hasTouch: touch })

      test('the monthly returns popover is 480px wide and whole on the screen', async ({ page }) => {
        await start(page)
        // The device emulation really is a touch screen here, and a mouse is not.
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(touch)
        await monthlyResults(page)
        const tip = page.getByRole('button', { name: '월간 수익률 설명', exact: true })
        const box = await open(page, tip, touch)
        expect(box.width).toBeCloseTo(480, 0)
        const area = (await page.locator('.lab-results').boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(-0.5)
        expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5)
        expect(box.y).toBeGreaterThanOrEqual(area.y - 0.5)
        expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 0.5)
        // The monthly returns text, which the ticket names, is read without a scrollbar at 1440×900. (The longest one, 대체지표 민감도, still
        // scrolls there at 480px: 273px of text in about 245px; not this ticket's.)
        if (width === 1440) expect(await bodyScrolls(page)).toBe(false)
        await close(page)
      })

      test('every "?" on every screen opens a box of at most 480px that is whole on the screen', async ({ page }) => {
        test.setTimeout(240_000)
        await start(page)
        const surfaces = ['lab', 'market', 'home', 'rebalance', 'log'] as const
        const seen = new Set<string>()
        for (const surface of surfaces) {
          if (surface !== 'lab') {
            await goTab(page, surface)
            await page.waitForTimeout(300)
          } else await monthlyResults(page)
          const names = await page.locator('.tip__btn:visible').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''))
          for (const name of names) {
            const tip = page.getByRole('button', { name, exact: true }).first()
            const box = await open(page, tip, touch)
            expect(box.width, `${surface} ${name}`).toBeLessThanOrEqual(480.5)
            expect(box.x, `${surface} ${name}`).toBeGreaterThanOrEqual(-0.5)
            expect(box.x + box.width, `${surface} ${name}`).toBeLessThanOrEqual(width + 0.5)
            expect(box.y, `${surface} ${name}`).toBeGreaterThanOrEqual(-0.5)
            expect(box.y + box.height, `${surface} ${name}`).toBeLessThanOrEqual(height + 0.5)
            expect(await cornersShown(page), `${surface} ${name}`).toBe(true)
            await close(page)
            seen.add(`${surface} ${name}`)
          }
        }
        // The screens were not empty: the ones that matter below are among them.
        expect([...seen].filter((s) => s.endsWith('금리 변화 설명')).length).toBeGreaterThan(0)
        expect([...seen].filter((s) => s.startsWith('home CCC')).length).toBeGreaterThan(0)
      })

      test('a "?" that is the farthest to the right on the market screen opens leftwards without leaving the screen', async ({ page }) => {
        await start(page)
        await page.getByTestId('tab-market').click()
        const tips = page.locator('.tip__btn:visible')
        await expect(tips.first()).toBeVisible()
        const marks = await tips.evaluateAll((els) => els.map((e) => ({ name: e.getAttribute('aria-label') ?? '', right: e.getBoundingClientRect().right })))
        const rightmost = marks.reduce((a, b) => (b.right > a.right ? b : a))
        const box = await open(page, page.getByRole('button', { name: rightmost.name, exact: true }).first(), touch)
        expect(box.x + box.width, rightmost.name).toBeLessThanOrEqual(width + 0.5)
        expect(box.x, rightmost.name).toBeGreaterThanOrEqual(-0.5)
        // It did not hide the "?" it explains: the box is on the other side of it, or below it.
        const mark = (await page.getByRole('button', { name: rightmost.name, exact: true }).first().boundingBox())!
        expect(box.y >= mark.y + mark.height - 0.5 || box.x + box.width >= mark.x + mark.width - 0.5).toBe(true)
        await close(page)
      })
    })
  }
}

for (const width of [768, 820, 1023]) {
  test.describe(`${width}×1000, between 768 and 1023`, () => {
    test.use({ viewport: { width, height: 1000 } })

    test('the popover keeps its 340px', async ({ page }) => {
      await start(page)
      await monthlyResults(page)
      const box = await open(page, page.getByRole('button', { name: '월간 수익률 설명', exact: true }), false)
      expect(box.width).toBeCloseTo(340, 0)
      expect(box.x).toBeGreaterThanOrEqual(-0.5)
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5)
      await close(page)
    })

    test('so does a "?" in the market summary that is at the right edge only from 1024', async ({ page }) => {
      await start(page)
      await page.getByTestId('tab-market').click()
      const box = await open(page, page.getByRole('button', { name: '금리 변화 설명', exact: true }), false)
      expect(box.width).toBeCloseTo(340, 0)
      expect(box.x).toBeGreaterThanOrEqual(-0.5)
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5)
      await close(page)
    })
  })
}

test.describe('402 phone', () => {
  test.use({ viewport: { width: 402, height: 874 }, hasTouch: true })

  test('the sheet is as wide as the screen, not 480px, and sits on the bottom edge', async ({ page }) => {
    await start(page)
    // The phone's lab keeps the evidence in a sheet (#161), and its "?" opens over that.
    await page.getByTestId('phone-actual-share').tap()
    const tip = page.getByRole('button', { name: '종목별 데이터 수준 타임라인 설명', exact: true })
    const box = await open(page, tip, true)
    await expect(pop(page)).toHaveCSS('position', 'fixed')
    expect(box.x).toBe(0)
    expect(box.width).toBe(402)
    expect(box.y + box.height).toBeCloseTo(874, 0)
    await close(page)
  })
})

test.describe('1440 then a phone width, with a box open', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  // The settings window is the shell's, so it and its open box stay while the app narrows; a screen under it is drawn anew.
  test('a box that slid into a window is the whole-width sheet once the app narrows', async ({ page }) => {
    await start(page)
    await page.getByTestId('open-settings').click()
    const box = await open(page, page.getByRole('button', { name: '화면 테마 설명', exact: true }), false)
    // The window is narrower than the 480px a box may take: the box gave up width and slid to stay inside it.
    const frame = (await page.getByTestId('settings').boundingBox())!
    expect(box.width).toBeLessThan(480)
    expect(box.x).toBeGreaterThanOrEqual(frame.x - 0.5)
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5)
    await page.setViewportSize({ width: 402, height: 874 })
    await expect(pop(page)).toHaveCSS('position', 'fixed')
    const sheet = (await pop(page).boundingBox())!
    expect(sheet.x).toBe(0)
    expect(sheet.width).toBe(402)
  })
})
