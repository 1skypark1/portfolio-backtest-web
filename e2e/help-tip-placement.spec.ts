// An open "?" popover is whole on the screen (#54). From 1024 the lab's results scroll in their own area under the pinned display (key
// figures, growth, drawdown); a "?" scrolled up to the top of that area used to open a box whose upper part the area cut off, right under
// the display. Judged by boxes: the popover is inside the viewport and the results area, so never over the display. A phone keeps its sheet.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'

async function openResults(page: Page): Promise<void> {
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
  // Monthly rebalancing: over 40 rebalances, so the weights "?" says its longest text (the "횟수가 많아" sentence).
  const cond = page.locator('.panelbar [data-p="cond"]')
  if (await cond.isVisible()) await cond.click()
  await page.getByTestId('rebalance-controls').locator('select').first().selectOption('monthly')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 20_000 })
  const res = page.locator('.panelbar [data-p="res"]')
  if (await res.isVisible()) await res.click()
  await expect(page.getByTestId('dashboard')).toBeVisible()
}

/** Scrolls the results area so the "?" sits 4px below its top edge (or as far as the area scrolls), the place the popover got cut. */
async function atTopOfResults(tip: Locator): Promise<void> {
  await tip.evaluate((button) => {
    const area = button.closest<HTMLElement>('.lab-results')!
    area.scrollTop += button.getBoundingClientRect().top - (area.getBoundingClientRect().top + 4)
  })
}

async function atBottomOfResults(page: Page): Promise<void> {
  await page.locator('.lab-results').evaluate((area) => (area.scrollTop = area.scrollHeight))
}

/** Opens the "?" and checks the box is whole: inside the screen, inside the results area, below the pinned display. Closes it again. */
async function opensWhole(page: Page, tip: Locator, text: string | RegExp): Promise<void> {
  const name = (await tip.getAttribute('aria-label')) ?? ''
  await tip.click()
  const pop = page.locator('.tip__pop')
  await expect(pop, name).toContainText(text)
  const box = (await pop.boundingBox())!
  const area = (await page.locator('.lab-results').boundingBox())!
  const display = (await page.getByTestId('display').boundingBox())!
  const { width, height } = page.viewportSize()!
  expect(box.x, name).toBeGreaterThanOrEqual(-0.5)
  expect(box.x + box.width, name).toBeLessThanOrEqual(width + 0.5)
  expect(box.y, name).toBeGreaterThanOrEqual(-0.5)
  expect(box.y + box.height, name).toBeLessThanOrEqual(height + 0.5)
  // The results area clips its content: a box that is whole is inside it, and the display is above it.
  expect(box.y, name).toBeGreaterThanOrEqual(area.y - 0.5)
  expect(box.y + box.height, name).toBeLessThanOrEqual(area.y + area.height + 0.5)
  expect(box.y, name).toBeGreaterThanOrEqual(display.y + display.height - 0.5)
  // Everything the box holds can be read: the title and 닫기 are in it, and paragraphs that do not fit a capped box scroll inside it.
  for (const part of [pop.locator('.tip__title'), pop.locator('.tip__close')]) {
    const r = (await part.boundingBox())!
    expect(r.y, name).toBeGreaterThanOrEqual(box.y - 0.5)
    expect(r.y + r.height, name).toBeLessThanOrEqual(box.y + box.height + 0.5)
  }
  const body = await pop.locator('.tip__body').evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight, overflow: getComputedStyle(element).overflowY }))
  if (body.scroll > body.client + 1) expect(body.overflow, name).toBe('auto')
  // Esc closes it and gives the focus back to the "?", as everywhere else.
  await page.keyboard.press('Escape')
  await expect(pop, name).toHaveCount(0)
  await expect(tip, name).toBeFocused()
}

for (const [width, height] of [[1440, 900], [1920, 1080], [1439, 900], [1024, 768], [768, 1024]] as const) {
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height } })

    test('a "?" scrolled up to the pinned display, or at the bottom of the results, opens a box that is whole on the screen', async ({ page }) => {
      await openResults(page)
      for (const [name, text] of [
        ['비중 변동 설명', '횟수가 많아'],
        ['월간 수익률 설명', '세로는 연도, 가로는 1월부터 12월입니다'],
      ] as const) {
        const tip = page.getByRole('button', { name, exact: true })
        await atTopOfResults(tip)
        await opensWhole(page, tip, text)
      }
      // The last card of the results: its box runs past the end of the area unless the area scrolls with it.
      await atBottomOfResults(page)
      const last = page.locator('.lab-results .tip__btn').last()
      await opensWhole(page, last, /./)
    })
  })
}

test.describe('402 phone', () => {
  test.use({ viewport: { width: 402, height: 874 } })

  test('a "?" of the phone\'s evidence sheet keeps its own sheet along the bottom edge', async ({ page }) => {
    await page.goto('/#/lab')
    await page.getByTestId('phone-actual-share').click()
    const tip = page.getByRole('button', { name: '종목별 데이터 수준 타임라인 설명', exact: true })
    await tip.scrollIntoViewIfNeeded()
    await tip.click()
    const pop = page.locator('.tip__pop')
    await expect(pop).toContainText('삼각형 표시는 출처가 주의를 적어 둔 구간')
    await expect(pop).toHaveCSS('position', 'fixed')
    const box = (await pop.boundingBox())!
    expect(box.x).toBe(0)
    expect(box.width).toBe(402)
    expect(box.y + box.height).toBeCloseTo(874, 0)
    await page.locator('.tip__close').click()
    await expect(pop).toHaveCount(0)
  })
})
