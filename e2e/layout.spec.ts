// Layout assertions of docs/design/README.md "M4 브리프에 넘길 항목" 1 and 2: no horizontal overflow at the named widths,
// the first chart inside the first screen, 44px touch targets on a phone, navigation by width, and signed colours.
// Runs on the synthetic fixture of e2e/fixtures (served by e2e/fixtures.ts), so it needs no real data.

import type { Page } from '@playwright/test'
import { freshGateway, useGateway } from './fixtures/account/gateway'
import { expect, test, goTab } from './fixtures'
import { overflowOffenders } from './overflow'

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
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the real dataset is not in public/data')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
}

test('the overflow check itself sees a wide element and a clipped panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  expect(await overflowOffenders(page)).toEqual([])
  await page.evaluate(() => {
    const wide = document.createElement('div')
    wide.style.cssText = 'width:900px;height:10px'
    document.querySelector('.plab__scroll')!.appendChild(wide)
  })
  expect((await overflowOffenders(page)).length).toBeGreaterThan(0)
  // Drawn off the left edge.
  await page.evaluate(() => {
    const left = document.createElement('div')
    left.style.cssText = 'position:relative;left:-60px;width:50px;height:10px'
    document.querySelector('.plab__scroll')!.appendChild(left)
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
    document.querySelector('.plab__scroll')!.appendChild(box)
  })
  expect((await overflowOffenders(page)).some((line) => line.includes('scrolls sideways'))).toBe(true)
})

for (const width of [390, 820]) {
  test(`has no overflow with two portfolios, the settings window and an account tab at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1180 })
    await open(page)
    if (width === 390) {
      // The phone's lab (#161): a second portfolio comes from a preset.
      await page.getByTestId('phone-row-picker').getByRole('button').click()
      await page.getByTestId('phone-picker').getByRole('button', { name: 'QQQ 100%', exact: true }).click()
      await page.waitForTimeout(400)
      expect(await overflowOffenders(page), 'lab').toEqual([])
      await page.getByTestId('tab-home').click()
      await page.getByTestId('phone-menu-open').click()
      await page.getByTestId('phone-menu-settings').getByRole('button').click()
    } else {
      await page.getByTestId('add-portfolio').selectOption({ index: 2 })
      await page.waitForTimeout(400)
      for (const key of ['comp', 'cond', 'res']) {
        await page.locator(`.panelbar [data-p="${key}"]`).click()
        await page.waitForTimeout(200)
        expect(await overflowOffenders(page), `panel ${key}`).toEqual([])
      }
      await page.getByTestId('open-settings').click()
    }
    await expect(page.getByTestId('settings')).toBeVisible()
    expect(await overflowOffenders(page), 'settings').toEqual([])
    await page.keyboard.press('Escape')
    // A phone's settings opened over 내 메뉴, which is still there.
    if (width === 390) {
      await expect(page.getByTestId('settings')).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('phone-menu')).toBeHidden()
    }
    // No gateway here: the tab shows its own "cannot reach the gateway" box, which must fit as well.
    await page.getByTestId('tab-home').click()
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    expect(await overflowOffenders(page), 'account tab').toEqual([])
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
        // The phone's bar floats 16px in from the sides and the bottom (phone-draft.html).
        expect(nav.width).toBe(shape.width - 32)
        expect(nav.y + nav.height).toBeCloseTo(shape.height - 16, 0)
      } else {
        expect(nav.x).toBe(0)
        expect(nav.height).toBeCloseTo(shape.height, 0)
        expect(Math.round(nav.width)).toBe(shape.nav === 'rail' ? 76 : 224)
      }
    })
  }

  test('the three account tabs ask for a login when there is no session', async ({ page }) => {
    await page.route('**/api/v1/**', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"SESSION_REQUIRED"}' }))
    await open(page)
    for (const id of ['home', 'rebalance', 'log']) {
      await goTab(page, id as 'home')
      await expect(page.getByTestId('login')).toBeVisible()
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
    // Below 768 the lab is the phone's, which has no keys (#161).
    await expect(page.getByTestId('panelbar')).toHaveCount(0)
    await expect(page.getByTestId('phone-row-weights')).toBeVisible()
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
    // The lab's own press areas are in phone-lab-past.spec.ts; the settings window is part of the shell too.
    await page.getByTestId('tab-home').click()
    // There is no gateway here, and the menu closes when the error screen arrives: open it after that.
    await expect(page.getByTestId('retry')).toBeVisible()
    await page.getByTestId('phone-menu-open').click()
    await page.getByTestId('phone-menu-settings').getByRole('button').click()
    await expect(page.getByTestId('settings')).toBeVisible()
    // The mark of a "?" is 16px by design; it takes the press in a 44px area (help-tips.spec.ts), so it is left out here.
    const small = await page.evaluate(() => {
      const out: string[] = []
      for (const el of document.querySelectorAll('.nav button, .panelbar button:not([disabled]), .display button:not(.tip__btn), .display summary, .settings button:not(.tip__btn), .lab-results button:not([disabled]):not(.tip__btn), .lab-results summary, .lab-results select, .panel-pane button:not([disabled]):not(.tip__btn), .panel-pane select, .panel-pane input:not([type="range"]):not([type="checkbox"]):not(.field__input)')) {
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

test('the lab keeps its panel when an account tab is visited', async ({ page }) => {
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

// #40: the frame has no width limit, so the sidebar sits on the left edge of any screen; home, rebalance and log put what
// is read on the left and state and lists on the right from 1440 (three to two); only a very wide screen caps the content.
test.describe('wide desktop', () => {
  const rect = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), width: Math.round(r.width) }
    })

  for (const width of [1440, 1920, 2560, 3200]) {
    test(`the frame and the sidebar reach the screen edges at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page)
      expect(await rect(page, '.app')).toMatchObject({ left: 0, width })
      expect(await rect(page, '.nav')).toMatchObject({ left: 0, width: 224 })
      // The lab fills the rest up to the content cap (2176 = a 2400px screen less the sidebar) and is centred beyond it.
      const lab = await rect(page, '.lab')
      const room = width - 224
      expect(lab.width).toBe(Math.min(room, 2176))
      expect(lab.left).toBe(224 + (room - lab.width) / 2)
    })
  }

  test('the market tab has no centred cap at 1920', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 900 })
    await open(page)
    await page.getByTestId('tab-market').click()
    const inner = await rect(page, '.mkt .acct__in')
    // The padding of the screen is 16px a side; the old 1240px cap would leave this far narrower.
    expect(inner.width).toBe(1920 - 224 - 32)
  })

  async function columns(page: Page, tab: 'home' | 'rebalance' | 'log', width: number) {
    await useGateway(page, freshGateway())
    await page.setViewportSize({ width, height: 1000 })
    await open(page)
    await goTab(page, tab as 'home')
    await expect(page.locator('.acct-col--side')).toBeVisible()
    // A card still being read is a loading line that the answer replaces: measured while it is being replaced, it is a
    // detached element at 0,0 (friction log F57).
    await expect(page.locator('.acct-cols').getByText('읽는 중입니다')).toHaveCount(0)
    // Only now can a failed read have drawn its box.
    await expect(page.getByTestId('gateway-error')).toHaveCount(0)
    // The wrappers are display: contents below 1440 (no box of their own), so the columns are measured by their first card.
    const main = await rect(page, '.acct-col--main > *')
    const side = await rect(page, '.acct-col--side > *')
    return { main, side }
  }

  for (const tab of ['home', 'rebalance', 'log'] as const) {
    test(`${tab} is two columns, three to two, from 1440`, async ({ page }) => {
      const { main, side } = await columns(page, tab, 1440)
      expect(main.left).toBeLessThan(side.left)
      expect(main.top).toBe(side.top)
      expect(main.width / side.width).toBeGreaterThan(1.4)
      expect(main.width / side.width).toBeLessThan(1.6)
      // No gap or band on either side: the two columns end where the screen padding does.
      expect(side.right).toBe(1440 - 16)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      expect(await overflowOffenders(page)).toEqual([])
    })

    test(`${tab} is one column below 1440`, async ({ page }) => {
      const { main, side } = await columns(page, tab, 1439)
      expect(main.left).toBe(side.left)
      expect(main.width).toBe(side.width)
      expect(side.top).toBeGreaterThan(main.top)
    })

    test(`${tab} keeps its columns inside the content cap on a very wide screen`, async ({ page }) => {
      const { main, side } = await columns(page, tab, 3200)
      const padded = 3200 - 224 - 32
      const cap = 2176
      expect(main.left).toBe(224 + 16 + (padded - cap) / 2)
      expect(side.right - main.left).toBe(cap)
    })
  }

  // A phone has its own home instead of this screen (e2e/phone-home.spec.ts).
  test('rebalance keeps its one-column order below 1440, on the iPad', async ({ page }) => {
    // Before the example plan's cutoff, so that the steps to place it are shown.
    await page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z'))
    for (const width of [820, 1439]) {
      await useGateway(page, freshGateway())
      await page.route('**/api/v1/plans/current', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await route.fallback()
      })
      await page.setViewportSize({ width, height: 1000 })
      await open(page)
      await goTab(page, 'rebalance')
      for (const id of ['plan', 'plan-dollars', 'plan-after', 'manual-guide', 'skip-button', 'contribution-form']) {
        await expect(page.getByTestId(id)).toBeVisible()
      }
      const tops = await page.evaluate(() =>
        ['plan', 'plan-dollars', 'plan-after', 'manual-guide', 'skip-button', 'contribution-form'].map((id) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().top),
      )
      expect(tops, `at ${width}`).toEqual([...tops].sort((a, b) => a - b))
      await page.unroute('**/api/v1/plans/current')
    }
  })

  test('the home state line spans both columns', async ({ page }) => {
    const { main, side } = await columns(page, 'home', 1920)
    const state = await rect(page, '[data-testid="home-status"]')
    expect(state.left).toBe(main.left)
    expect(state.right).toBe(side.right)
  })
})
