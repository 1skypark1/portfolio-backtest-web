// Layout assertions of docs/design/README.md "M4 브리프에 넘길 항목" 1 and 2: no horizontal overflow at the named widths,
// the first chart inside the first screen, 44px touch targets on a phone, navigation by width, and signed colours.
// Runs on the synthetic fixture of e2e/fixtures (served by e2e/fixtures.ts), so it needs no real data.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

const VIEWPORTS = [
  { name: 'phone 390', width: 390, height: 844 },
  { name: 'iPad portrait 820', width: 820, height: 1180 },
  { name: 'iPad landscape 1180', width: 1180, height: 820 },
  { name: 'desktop 1440', width: 1440, height: 900 },
  { name: 'Split View 320', width: 320, height: 700 },
  { name: 'Split View 507', width: 507, height: 900 },
  { name: 'Split View 694', width: 694, height: 900 },
] as const

async function open(page: Page): Promise<void> {
  await page.goto('/')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the real dataset is not in public/data')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
}

/**
 * Two kinds of sideways overflow: an element drawn past the viewport edge, and an element that clips or scrolls its
 * contents sideways (a panel with a hidden horizontal scrollbar). Tables meant to scroll carry `.scroll-x` and are exempt.
 */
async function overflowOffenders(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const limit = window.innerWidth + 0.5
    const out: string[] = []
    // A line cut with an ellipsis, or a text field longer than its box, says so on screen; that is not a sideways scroll.
    const isClippingBox = (el: Element): boolean => {
      const style = getComputedStyle(el)
      // A table wrapper scrolls on purpose; whether it fits its place is the drawn-past-the-edge check above.
      if (el.id === 'root' || el.classList.contains('app') || el.classList.contains('scroll-x')) return false
      if (['INPUT', 'SELECT', 'TEXTAREA', 'CANVAS'].includes(el.tagName) || style.textOverflow === 'ellipsis') return false
      return style.overflowX !== 'visible'
    }
    const label = (el: Element): string => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`
    for (const el of document.body.querySelectorAll('*')) {
      // Inside a table meant to scroll, or hidden on purpose. `.scroll-x` itself is checked: it must fit its parent.
      if (el.parentElement?.closest('.scroll-x, .visually-hidden, dialog:not([open])') || el.closest('.visually-hidden, dialog:not([open])')) continue
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (getComputedStyle(el).position === 'fixed') continue
      if (rect.right > limit || rect.left < -0.5) out.push(`${label(el)} drawn from ${Math.round(rect.left)}px to ${Math.round(rect.right)}px`)
      else if (isClippingBox(el) && el.scrollWidth > el.clientWidth + 1) {
        out.push(`${label(el)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`)
      }
    }
    return out.slice(0, 8)
  })
}

test('the overflow check itself sees a wide element and a clipped panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  expect(await overflowOffenders(page)).toEqual([])
  await page.evaluate(() => {
    const wide = document.createElement('div')
    wide.style.cssText = 'width:900px;height:10px'
    document.querySelector('.panels')!.appendChild(wide)
  })
  expect((await overflowOffenders(page)).length).toBeGreaterThan(0)
  // Drawn off the left edge.
  await page.evaluate(() => {
    const left = document.createElement('div')
    left.style.cssText = 'position:relative;left:-60px;width:50px;height:10px'
    document.querySelector('.panels')!.appendChild(left)
  })
  expect((await overflowOffenders(page)).some((line) => line.includes('from -'))).toBe(true)
})

test('the overflow check sees a box that clips its contents sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await page.evaluate(() => {
    const box = document.createElement('div')
    box.className = 'probe'
    box.style.cssText = 'overflow:hidden;width:100px;height:10px'
    box.innerHTML = '<div style="width:300px;height:5px"></div>'
    document.querySelector('.panels')!.appendChild(box)
  })
  expect((await overflowOffenders(page)).some((line) => line.includes('scrolls sideways'))).toBe(true)
})

for (const width of [390, 820]) {
  test(`has no overflow with two portfolios, the settings window and a locked tab at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1180 })
    await open(page)
    await page.getByTestId('add-portfolio').selectOption({ index: 2 })
    await page.waitForTimeout(400)
    for (const key of ['comp', 'cond', 'res']) {
      await page.locator(`.panelbar [data-p="${key}"]`).click()
      await page.waitForTimeout(200)
      expect(await overflowOffenders(page), `panel ${key}`).toEqual([])
    }
    await page.getByTestId(width === 390 ? 'open-settings-phone' : 'open-settings').click()
    await expect(page.getByTestId('settings')).toBeVisible()
    expect(await overflowOffenders(page), 'settings').toEqual([])
    await page.keyboard.press('Escape')
    await page.getByTestId('tab-home').click()
    expect(await overflowOffenders(page), 'locked tab').toEqual([])
  })
}

for (const vp of VIEWPORTS) {
  test.describe(vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } })

    test('has no horizontal overflow on any panel', async ({ page }) => {
      await open(page)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      for (const key of ['comp', 'cond', 'res']) {
        const button = page.locator(`.panelbar [data-p="${key}"]`)
        if (await button.isVisible()) await button.click()
        await page.waitForTimeout(150)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        expect(await overflowOffenders(page), `panel ${key}`).toEqual([])
      }
    })

    test('shows the growth chart whole on the first screen', async ({ page }) => {
      await open(page)
      const box = await page.getByTestId('display-charts').locator('canvas').first().boundingBox()
      expect(box).not.toBeNull()
      expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height)
    })
  })
}

test.describe('navigation by width', () => {
  const shapes = [
    { width: 390, height: 844, nav: 'bottom' },
    { width: 820, height: 1180, nav: 'rail' },
    { width: 1180, height: 820, nav: 'rail' },
    { width: 1440, height: 900, nav: 'sidebar' },
  ] as const
  for (const shape of shapes) {
    test(`${shape.width}: ${shape.nav}`, async ({ page }) => {
      await page.setViewportSize({ width: shape.width, height: shape.height })
      await open(page)
      const nav = (await page.getByTestId('nav').boundingBox())!
      if (shape.nav === 'bottom') {
        expect(nav.width).toBe(shape.width)
        expect(nav.y + nav.height).toBeCloseTo(shape.height, 0)
      } else {
        expect(nav.x).toBe(0)
        expect(nav.height).toBeCloseTo(shape.height, 0)
        expect(Math.round(nav.width)).toBe(shape.nav === 'rail' ? 76 : 224)
      }
    })
  }

  test('the three tabs without data say when they open', async ({ page }) => {
    await open(page)
    for (const id of ['home', 'rebalance', 'log']) {
      await page.getByTestId(`tab-${id}`).click()
      await expect(page.getByTestId('locked-screen')).toContainText('계좌를 연결한 뒤에 열립니다')
    }
    await page.getByTestId('tab-lab').click()
    await expect(page.getByTestId('display')).toBeVisible()
  })
})

test.describe('width changes after the page has loaded', () => {
  // The app tracks its own width (ResizeObserver) to decide whether the results panel is always mounted (from 1024px)
  // or only behind its tab. A window resized after load (iPad rotation, Split View, a desktop window) must follow.
  test('the results panel follows the width when the viewport changes after load', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 })
    await open(page)
    const results = page.getByTestId('results')
    // Below 1024 the results sit behind their key and are not mounted until it is chosen.
    await expect(results).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(results).toBeVisible()
    await page.setViewportSize({ width: 800, height: 900 })
    await expect(results).toHaveCount(0)
    await page.setViewportSize({ width: 1180, height: 820 })
    await expect(results).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(results).toHaveCount(0)
    // The key for the results is shown again once they are not side by side.
    await expect(page.locator('.panelbar [data-p="res"]')).toBeVisible()
  })

  test('a panel that was always shown goes behind its key when the window narrows after load', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    await expect(page.getByTestId('results')).toBeVisible()
    await page.setViewportSize({ width: 800, height: 900 })
    await expect(page.getByTestId('results')).toHaveCount(0)
  })
})

test.describe('touch targets on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('every pressable thing in the shell is 44px', async ({ page }) => {
    await open(page)
    // The results panel and the settings window are part of the shell too.
    await page.locator('.panelbar [data-p="res"]').click()
    await page.waitForTimeout(300)
    await page.getByTestId('open-settings-phone').click()
    await expect(page.getByTestId('settings')).toBeVisible()
    const small = await page.evaluate(() => {
      const out: string[] = []
      for (const el of document.querySelectorAll('.nav button, .panelbar button:not([disabled]), .display button, .display summary, .settings button, .lab-results button:not([disabled]), .lab-results summary, .lab-results select, .panel-pane button:not([disabled]), .panel-pane select, .panel-pane input:not([type="range"]):not([type="checkbox"]):not(.field__input)')) {
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) continue
        if (rect.height < 43.5 || rect.width < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 16)}" ${Math.round(rect.width)}x${Math.round(rect.height)}`)
      }
      return out
    })
    expect(small).toEqual([])
  })
})

test('signs are written and coloured: up red, down blue', async ({ page }) => {
  await open(page)
  const cagr = page.getByTestId('kpi-cagr').locator('.read__value')
  await expect(cagr).toHaveText(/^\+/)
  await expect(cagr).toHaveClass(/tone-up/)
  const mdd = page.getByTestId('kpi-mdd').locator('.read__value')
  await expect(mdd).toHaveText(/^−/)
  await expect(mdd).toHaveClass(/tone-down/)
  const [up, down] = await page.evaluate(() => {
    const color = (cls: string): string => getComputedStyle(document.querySelector(`.${cls}`)!).color
    return [color('tone-up'), color('tone-down')]
  })
  const rgb = (css: string): number[] => css.match(/\d+/g)!.slice(0, 3).map(Number)
  expect(rgb(up)[0]).toBeGreaterThan(rgb(up)[2]!)
  expect(rgb(down)[2]).toBeGreaterThan(rgb(down)[0]!)
})

test('the chart does not move when a portfolio is picked (INT-09)', async ({ page }) => {
  await open(page)
  const canvas = page.getByTestId('display-charts').locator('canvas').first()
  const before = await canvas.boundingBox()
  await page.getByTestId('add-portfolio').selectOption({ index: 1 })
  await page.waitForTimeout(300)
  const after = await canvas.boundingBox()
  expect(after!.y).toBe(before!.y)
  expect(after!.height).toBe(before!.height)
})

test('a weight sum off 100% keeps the last result on screen, dimmed (INT-03)', async ({ page }) => {
  await open(page)
  const cagrBefore = await page.getByTestId('kpi-cagr').innerText()
  await page.locator('input[data-testid="weight-input"]').first().fill('70')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('reliability-line')).toHaveAttribute('data-held', 'true')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible()
  expect(await page.getByTestId('kpi-cagr').innerText()).toBe(cagrBefore)
})

test('a held result is dropped once another setting changes', async ({ page }) => {
  await open(page)
  await page.locator('input[data-testid="weight-input"]').first().fill('70')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('reliability-line')).toHaveAttribute('data-held', 'true')
  await page.locator('.panelbar [data-p="cond"]').click()
  await page.locator('input[data-testid="monthly-amount"]').fill('100000')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('reliability-line')).not.toHaveAttribute('data-held', 'true')
})

test('the lab keeps its panel when a locked tab is visited', async ({ page }) => {
  await open(page)
  await page.locator('.panelbar [data-p="cond"]').click()
  await page.getByTestId('tab-home').click()
  await page.getByTestId('tab-lab').click()
  await expect(page.locator('.panelbar [data-p="cond"]')).toHaveAttribute('aria-selected', 'true')
})

test('a held result is dropped when the portfolio that failed is deleted', async ({ page }) => {
  await open(page)
  await page.getByTestId('add-portfolio').selectOption({ index: 2 })
  await expect(page.getByTestId('portfolio-card')).toHaveCount(2)
  const cards = page.getByTestId('portfolio-card')
  for (const index of [0, 1]) {
    await cards.nth(index).locator('input[data-testid="weight-input"]').first().fill('70')
    await page.keyboard.press('Tab')
  }
  await expect(page.getByTestId('reliability-line')).toHaveAttribute('data-held', 'true')
  await cards.first().getByTestId('delete-portfolio').click()
  await expect(page.getByTestId('portfolio-card')).toHaveCount(1)
  await expect(page.getByTestId('reliability-line')).not.toHaveAttribute('data-held', 'true')
})

test('"신뢰도 자세히" scrolls the results pane and leaves the pinned frame alone', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  await open(page)
  await page.locator('.panelbar [data-p="res"]').click()
  await page.getByRole('button', { name: '신뢰도 자세히' }).click()
  await page.waitForTimeout(300)
  const scrolled = await page.evaluate(() => ({
    app: document.querySelector('.app')!.scrollTop,
    lab: document.querySelector('.lab')!.scrollTop,
    view: document.querySelector('.view')!.scrollTop,
    page: window.scrollY,
    display: Math.round(document.querySelector('.display')!.getBoundingClientRect().top),
  }))
  expect(scrolled).toEqual({ app: 0, lab: 0, view: 0, page: 0, display: 0 })
})
