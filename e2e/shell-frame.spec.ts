// The app frame of the home-screen app (#28): the root is fixed to the screen, and the top safe area (the status bar,
// which black-translucent lets the page draw under) is taken once by the shell, so no tab repeats it or forgets it.
// A browser has no safe area, so the status bar is stood in for by overriding the --safe-t token. What this cannot show
// is iOS itself reporting a viewport shorter than the screen in standalone mode; that was checked in the iOS simulator.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

const STATUS_BAR = 47

async function ready(page: Page): Promise<void> {
  await page.goto('/')
  await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
}

async function withStatusBar(page: Page): Promise<void> {
  await page.addStyleTag({ content: `:root { --safe-t: ${STATUS_BAR}px; }` })
}

const top = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().top))

test('the app root is fixed to the screen and the tab bar sits on the bottom edge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await ready(page)
  const frame = await page.evaluate(() => {
    const app = document.querySelector('.app')!
    const nav = document.querySelector('.nav')!.getBoundingClientRect()
    const rect = app.getBoundingClientRect()
    return {
      position: getComputedStyle(app).position,
      rect: [rect.left, rect.top, rect.width, rect.height],
      navBottom: Math.round(nav.bottom),
      scrollable: document.documentElement.scrollHeight > window.innerHeight,
    }
  })
  expect(frame.position).toBe('fixed')
  expect(frame.rect).toEqual([0, 0, 390, 844])
  expect(frame.navBottom).toBe(844)
  expect(frame.scrollable).toBe(false)
})

for (const width of [390, 820]) {
  test(`every tab starts below the status bar, once, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1180 })
    await ready(page)
    await withStatusBar(page)
    // Wide layouts have the rail in the first column; the content (.view) is what must clear the status bar.
    expect(await top(page, '.view'), 'lab view').toBe(STATUS_BAR)
    expect(await top(page, '.display'), 'lab display is not padded a second time').toBe(STATUS_BAR)
    for (const tab of ['tab-market', 'tab-home', 'tab-rebalance', 'tab-log']) {
      await page.getByTestId(tab).click()
      expect(await top(page, '.view'), tab).toBe(STATUS_BAR)
    }
    // The account tabs' own padding starts under the status bar, not over it.
    expect(await top(page, '.acct'), 'account screen').toBe(STATUS_BAR)
  })
}
