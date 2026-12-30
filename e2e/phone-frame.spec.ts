// What the phone frame keeps and where it puts things (#182): the place each tab was left at, the head that follows it, a
// tapped notification, the accepted-halt line and the "?" at a larger text size. Fake gateway and synthetic data only.

import type { Page } from '@playwright/test'
import { documentText } from '../src/features/forecast/planDocument'
import { EMPTY_FORM } from '../src/features/forecast/planModel'
import { freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 390, height: 560 }, hasTouch: true })

const PLAN = documentText(
  {
    ...EMPTY_FORM,
    currentAge: 35,
    retirementAge: 55,
    endAge: 90,
    assets: [{ ...EMPTY_FORM.assets[0]!, amountKrw: 123_456_789, growthKind: 'proxy', proxyId: 'SPY' }],
    incomes: [{ ...EMPTY_FORM.incomes[0]!, monthlyKrw: 7_654_321 }],
    expenses: [{ ...EMPTY_FORM.expenses[0]!, monthlyKrw: 3_333_333 }],
  },
  '2026-12',
)

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.route('**/api/v1/life-plan*', (route) => route.fulfill({ json: { version: 1, plan: JSON.parse(PLAN) as object } }))
  await page.goto(`/${hash}`)
}

const SCREEN = { home: '.view .acct:not(.mkt)', lab: '.view .plab__scroll', forecast: '.view .pfut__scroll' } as const
const top = (page: Page, tab: keyof typeof SCREEN) => page.locator(SCREEN[tab]).evaluate((el) => Math.round(el.scrollTop))
const scrollTo = (page: Page, tab: keyof typeof SCREEN, by: number) => page.locator(SCREEN[tab]).evaluate((el, by) => void (el.scrollTop = by), by)
const tall = (page: Page, tab: keyof typeof SCREEN) => expect.poll(() => page.locator(SCREEN[tab]).evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 30_000 }).toBeGreaterThan(120)
const head = (page: Page) => page.getByTestId('phone-head')
const tapped = (page: Page) => page.evaluate(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { pbl: 'notification' } })))

for (const tab of ['home', 'lab', 'forecast'] as const) {
  test(`the ${tab} tab comes back where it was left, with the head folded`, async ({ page }) => {
    await open(page, freshGateway(), `#/${tab}`)
    await tall(page, tab)
    await scrollTo(page, tab, 100)
    await expect(head(page)).toHaveAttribute('data-collapsed', 'true')
    await page.getByTestId('tab-market').click()
    await expect(page.getByTestId('phone-market-list')).toBeVisible()
    await expect(head(page)).toHaveAttribute('data-collapsed', 'false')
    await page.getByTestId(`tab-${tab}`).click()
    await expect.poll(() => top(page, tab)).toBe(100)
    await expect(head(page)).toHaveAttribute('data-collapsed', 'true')
  })
}

test('the head unfolds when the screen is drawn anew at its top with no scroll', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/lab')
  await tall(page, 'lab')
  await scrollTo(page, 'lab', 100)
  await expect(head(page)).toHaveAttribute('data-collapsed', 'true')
  await page.locator(SCREEN.lab).evaluate((el) => el.replaceWith(el.cloneNode(true)))
  await expect(head(page)).toHaveAttribute('data-collapsed', 'false')
})

for (const [name, act] of [
  ['a key', (page: Page) => page.keyboard.press('Shift')],
  ['a focus moved into the screen', (page: Page) => page.getByTestId('home-status').focus()],
] as const) {
  test(`bringing the place back stops on ${name}`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw)
    await tall(page, 'home')
    await scrollTo(page, 'home', 120)
    await page.getByTestId('tab-market').click()
    // The home comes back short: its account answers late.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/v1/account', async (route) => {
      await held
      await route.fallback()
    })
    await page.getByTestId('tab-home').click()
    await expect(page.getByTestId('home-status')).toBeVisible()
    await act(page)
    release()
    await tall(page, 'home')
    await page.waitForTimeout(200)
    expect(await top(page, 'home')).toBeLessThan(100)
  })
}

test('a tapped notification shows the card at the top of the home, not the place kept there', async ({ page }) => {
  await open(page, freshGateway())
  await tall(page, 'home')
  await scrollTo(page, 'home', 120)
  await tapped(page)
  await expect.poll(() => top(page, 'home')).toBe(0)

  await scrollTo(page, 'home', 120)
  await page.getByTestId('tab-market').click()
  await tapped(page)
  await page.evaluate(() => void (window.location.hash = '#/rebalance'))
  await tall(page, 'home')
  await page.waitForTimeout(200)
  expect(await top(page, 'home')).toBe(0)
})

test('puts the accepted-halt line under the head and the warning line, below the status bar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const gw = freshGateway()
  await open(page, gw, '#/market')
  await page.addStyleTag({ content: ':root { --safe-t: 59px }' })
  await expect(page.getByTestId('phone-warning')).toBeVisible()
  await page.getByTestId('phone-menu-open').click()
  await page.getByTestId('phone-menu-halt').getByRole('button').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-sheet')).toContainText('정지 요청은 받아들여졌습니다')
  await page.keyboard.press('Escape')
  const box = async (id: string) => (await page.getByTestId(id).boundingBox())!
  await expect(page.getByTestId('halt-accepted')).toBeVisible()
  await expect(page.getByTestId('phone-warning')).toContainText('주문 정지됨')
  const [line, warning, title, list] = [await box('halt-accepted'), await box('phone-warning'), await box('phone-head'), await box('market')]
  expect(title.y).toBeGreaterThanOrEqual(59)
  expect(warning.y).toBeGreaterThanOrEqual(title.y + title.height)
  expect(line.y).toBeGreaterThanOrEqual(warning.y + warning.height)
  expect(list.y).toBeGreaterThanOrEqual(line.y + line.height)
})

for (const [width, size] of [[390, '100%'], [390, '200%']] as const) {
  test(`the "?" circle holds its mark at ${size} text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page, freshGateway(), '#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    const mark = page.getByRole('button', { name: '성공 확률 설명', exact: true })
    await expect(mark).toBeVisible({ timeout: 30_000 })
    const [wide, high, font] = await mark.evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height, parseFloat(getComputedStyle(el).fontSize)])
    expect([wide, high]).toEqual(size === '100%' ? [16, 16] : [32, 32])
    expect(wide).toBeGreaterThanOrEqual(font * 1.3)
  })
}

test('from 768 the focus ring in the market table is the colour of the text', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.goto('/#/market')
  for (const selector of ['.mkt__sort', '.mkt__open']) {
    const control = page.locator(selector).first()
    await control.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(control).toBeFocused()
    const [ring, text] = await control.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(el).color])
    expect(ring, selector).toBe(text)
  }
})

test('the read time stays on the screen at 200% text while it is being read again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, freshGateway())
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expect(page.getByTestId('home-status')).toBeVisible()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/v1/status', async (route) => {
    await held
    await route.fallback()
  })
  await page.getByTestId('phone-menu-open').click()
  await expect(page.getByTestId('home-asof')).toContainText('다시 읽는 중')
  expect(await page.locator(SCREEN.home).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  release()
})
