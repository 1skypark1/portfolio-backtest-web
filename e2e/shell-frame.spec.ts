// The app frame of the home-screen app (#28): the root is fixed to the screen, and the top safe area (the status bar,
// which black-translucent lets the page draw under) is taken once by the shell, so no tab repeats it or forgets it.
// A browser has no safe area, so the status bar is stood in for by overriding the --safe-t token. What this cannot show
// is iOS itself reporting a viewport shorter than the screen in standalone mode; that was checked in the iOS simulator
// (docs/harness/friction-log.md F37), and the standalone rule here is only checked for what it sets.

import type { Page } from '@playwright/test'
import { expect, test, goTab } from './fixtures'

const STATUS_BAR = 47

async function ready(page: Page): Promise<void> {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
}

/** Where the content starts: the phone has a row (the lab's switch, the warning line) above the view. A row's own margin
 * is part of the content, so it is taken off: what is measured is what the shell leaves for the status bar. */
const contentTop = (page: Page) =>
  page.locator('.shell > .pwarn, .shell > .psub, .shell > .view').evaluateAll((els) => Math.round(Math.min(...els.map((el) => el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).marginTop)))))

async function withStatusBar(page: Page): Promise<void> {
  await page.addStyleTag({ content: `:root { --safe-t: ${STATUS_BAR}px; }` })
}

const topOf = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().top))

test('the app root is fixed to the screen and the tab bar floats just above the bottom edge', async ({ page }) => {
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
  expect(frame.navBottom).toBe(844 - 16)
  expect(frame.scrollable).toBe(false)
})

test('the home-screen app rule makes the frame as tall as the whole screen and keeps the page from scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await ready(page)
  // Chromium cannot be put in standalone mode, so the rule is read from the stylesheet instead of its effect; the effect
  // (the tab bar painted down to the bottom edge on an iPhone) was checked in the iOS simulator.
  const rules = await page.evaluate(() => {
    const found: Record<string, string> = {}
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        if (!(rule instanceof CSSMediaRule) || !rule.conditionText.includes('display-mode')) continue
        for (const inner of Array.from(rule.cssRules)) {
          if (inner instanceof CSSStyleRule) found[inner.selectorText.replace(/\s+/g, ' ')] = inner.style.cssText
        }
      }
    }
    return found
  })
  expect(rules['.app']).toContain('position: absolute')
  expect(rules['.app']).toContain('height: 100lvh')
  expect(rules['html, body']).toContain('overflow: hidden')
})

// iOS draws a soft blur over the top edge of the home-screen app that reaches past the safe area (#38, measured in the
// simulator: a first line 8pt below the safe area is still soft, 16pt is sharp). Chromium cannot be put in standalone
// mode, so the standalone `.shell` rule is lifted out of its media query and applied here, and its place in the
// stylesheet (after the base `.shell` rule, or it loses on a real device) is read from the rule order.
const EDGE_CLEARANCE = 16

for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
  test(`in the home-screen app every tab starts below the top-edge blur, not at the status bar, at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await ready(page)
    await withStatusBar(page)
    const found = await page.evaluate(() => {
      for (const sheet of Array.from(document.styleSheets)) {
        const rules = Array.from(sheet.cssRules)
        const base = rules.findIndex((r) => r instanceof CSSStyleRule && r.selectorText === '.shell')
        const standalone = rules.findIndex(
          (r) =>
            r instanceof CSSMediaRule &&
            r.conditionText.includes('display-mode') &&
            Array.from(r.cssRules).some((x) => x instanceof CSSStyleRule && x.selectorText === '.shell'),
        )
        if (base < 0 || standalone < 0) continue
        const media = rules[standalone] as CSSMediaRule
        const rule = Array.from(media.cssRules).find((x) => x instanceof CSSStyleRule && x.selectorText === '.shell')!
        return { cssText: rule.cssText, afterBase: standalone > base }
      }
      return null
    })
    expect(found, 'a .shell rule inside the display-mode media query, and the base .shell rule').not.toBeNull()
    expect(found!.afterBase, 'the standalone .shell rule comes after the base one, or it loses on source order').toBe(true)
    await page.addStyleTag({ content: found!.cssText })
    for (const tab of ['market', 'home', 'rebalance', 'log', 'lab']) {
      await goTab(page, tab as 'home')
      expect(await contentTop(page), tab).toBe(STATUS_BAR + EDGE_CLEARANCE)
    }
    // An installed desktop app is standalone too and has no status bar: nothing is added there.
    await page.addStyleTag({ content: ':root { --safe-t: 0px; }' })
    expect(await contentTop(page), 'no safe area, no clearance').toBe(0)
    await page.addStyleTag({ content: `:root { --safe-t: ${STATUS_BAR}px; }` })
    if (size.width >= 768) {
      expect(await topOf(page, '.nav'), 'the rail starts below the clearance too').toBe(STATUS_BAR + EDGE_CLEARANCE)
    } else {
      // The tab bar is not moved by it: the frame is the same height, the extra space comes out of the view.
      const navBottom = await page.locator('.nav').evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
      expect(navBottom).toBe(size.height - 16)
    }
  })
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 1440, height: 900 },
] as const

for (const size of SIZES) {
  test(`every tab starts below the status bar, once, at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await ready(page)
    await withStatusBar(page)
    // Wide layouts have the rail in the first column; the content (.view) is what must clear the status bar.
    expect(await contentTop(page), 'lab').toBe(STATUS_BAR)
    // On a phone the lab's first row also stands 20px clear of it, as the draft has it.
    if (size.width < 768) expect(await topOf(page, '.psub')).toBe(STATUS_BAR + 20)
    expect(await topOf(page, '[data-testid="display"]'), 'lab display is not padded a second time').toBe(await topOf(page, '.view'))
    if (size.width >= 768) {
      expect(await topOf(page, '.nav'), 'the rail starts below the status bar too').toBe(STATUS_BAR)
    } else {
      const navBottom = await page.locator('.nav').evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
      expect(navBottom, 'the tab bar stays 16px above the bottom edge').toBe(size.height - 16)
    }
    for (const tab of ['market', 'home', 'rebalance', 'log']) {
      await goTab(page, tab as 'home')
      expect(await contentTop(page), tab).toBe(STATUS_BAR)
      // The account screens' own padding starts where the view does, not over the status bar.
      if (tab !== 'market') expect(await topOf(page, '.acct'), `${tab} screen`).toBe(await topOf(page, '.view'))
    }
  })
}
