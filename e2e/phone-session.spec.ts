// The session behind 내 메뉴 on every phone tab (#182): what a log out or an ended session takes off the screen, what the
// menu says when the status cannot be read, and what an accepted halt leaves behind. Fake gateway only; every amount is
// made up.

import type { Page } from '@playwright/test'
import { documentText } from '../src/features/forecast/planDocument'
import { EMPTY_FORM, type ForecastForm } from '../src/features/forecast/planModel'
import { freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { expect, test } from './fixtures'

const PHONE = { width: 390, height: 844 }
test.use({ viewport: PHONE, hasTouch: true })

const PLAN: ForecastForm = {
  ...EMPTY_FORM,
  currentAge: 35,
  retirementAge: 55,
  endAge: 90,
  assets: [{ ...EMPTY_FORM.assets[0]!, amountKrw: 123_456_789, growthKind: 'proxy', proxyId: 'SPY' }],
  incomes: [{ ...EMPTY_FORM.incomes[0]!, monthlyKrw: 7_654_321 }],
  expenses: [{ ...EMPTY_FORM.expenses[0]!, monthlyKrw: 3_333_333 }],
}

/**
 * The fake gateway with a saved life plan, then the app. `reachable` false: the gateway no longer answers for the plan, so
 * only the app itself can take it off the screen.
 */
async function openWithPlan(page: Page, gw: FakeGateway, hash: string): Promise<{ reachable: boolean }> {
  const server = { reachable: true }
  await useGateway(page, gw)
  // after the gateway's catch-all route: the last one registered answers
  await page.route('**/api/v1/life-plan*', (route) =>
    server.reachable ? route.fulfill({ json: { version: 1, plan: JSON.parse(documentText(PLAN, '2026-12')) as object } }) : route.abort('internetdisconnected'),
  )
  await page.goto(`/${hash}`)
  return server
}

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

const menuButton = (page: Page) => page.getByTestId('phone-menu-open')
const row = (page: Page, id: string) => page.getByTestId(id).getByRole('button')
const comeBack = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))

async function planShown(page: Page): Promise<void> {
  await expect(page.getByTestId('phone-age')).toContainText('55세')
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('phone-row-save')).toContainText('저장됨')
}

async function planGone(page: Page): Promise<void> {
  await expect(page.getByTestId('phone-no-plan')).toBeVisible()
  await expect(page.getByTestId('phone-age')).toHaveCount(0)
  await expect(page.getByTestId('forecast-success')).toHaveCount(0)
  await expect(page.getByTestId('phone-row-save')).toHaveCount(0)
}

test('a log out from the menu on the forecast takes the saved plan off the screen at once', async ({ page }) => {
  const gw = freshGateway()
  const server = await openWithPlan(page, gw, '#/forecast')
  await planShown(page)
  await menuButton(page).click()
  server.reachable = false
  await row(page, 'phone-menu-logout').click()
  await planGone(page)
  await expect(page.getByTestId('phone-no-plan')).toContainText('화면에서 지웠습니다.')
})

test('a log out on another tab leaves nothing to come back to on the forecast', async ({ page }) => {
  const gw = freshGateway()
  const server = await openWithPlan(page, gw, '#/forecast')
  await planShown(page)
  await page.getByTestId('tab-home').click()
  await menuButton(page).click()
  server.reachable = false
  await row(page, 'phone-menu-logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
  await page.getByTestId('tab-forecast').click()
  await planGone(page)
})

test('a session that the menu finds ended takes the saved plan off the screen', async ({ page }) => {
  const gw = freshGateway()
  const server = await openWithPlan(page, gw, '#/forecast')
  await planShown(page)
  server.reachable = false
  gw.session = false
  await menuButton(page).click()
  await planGone(page)
})

test('from 768, a log out on the home leaves nothing to come back to on the forecast', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  const gw = freshGateway()
  const server = await openWithPlan(page, gw, '#/forecast')
  await expect(page.getByTestId('fc-current-age')).toHaveValue('35')
  await page.getByTestId('tab-home').click()
  server.reachable = false
  await page.getByTestId('logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
  await page.getByTestId('tab-forecast').click()
  await expect(page.getByTestId('fc-current-age')).toHaveValue('')
})

test('a confirmed halt is not announced again when a later status read fails, and the menu stays open', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  await menuButton(page).click()
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('menu-halted')).toBeVisible()
  await page.keyboard.press('Escape')
  gw.force.set('GET /api/v1/status', { status: 500 })
  const reads = () => gw.calls.filter((c) => c.path === '/api/v1/status').length
  const before = reads()
  await menuButton(page).click()
  await expect.poll(reads).toBeGreaterThan(before)
  await page.waitForTimeout(200)
  await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
  await expect(page.getByTestId('phone-menu')).toBeVisible()
  await expect(page.getByTestId('menu-halted')).toBeVisible()
})

for (const tab of ['market', 'lab', 'forecast']) {
  test(`when the first status read on ${tab} failed, the menu says so, retries and gets the halt back`, async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await open(page, gw, `#/${tab}`)
    await menuButton(page).click()
    const unread = page.getByTestId('menu-unread')
    await expect(unread).toContainText('주문 정지 여부를 알 수 없고')
    await expect(page.getByTestId('phone-menu-settings')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menuButton(page)).toBeFocused()
    // Opening it reads again, with no button pressed.
    gw.force.clear()
    await menuButton(page).click()
    await expect(row(page, 'phone-menu-halt')).toBeVisible()
    await expect(unread).toHaveCount(0)
  })
}

test('the menu retries with its button, and a return to the app reads again', async ({ page }) => {
  const gw = freshGateway()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await open(page, gw, '#/market')
  await menuButton(page).click()
  await expect(page.getByTestId('menu-unread')).toBeVisible()
  await page.getByTestId('menu-retry').focus()
  const reads = () => gw.calls.filter((c) => c.path === '/api/v1/status').length
  const before = reads()
  await page.keyboard.press('Enter')
  // The button takes no press while it reads, so the second one waits for the first read to end.
  await expect.poll(reads).toBeGreaterThan(before)
  await expect(page.getByTestId('menu-retry')).toHaveText('다시 시도')
  await expect(page.getByTestId('menu-retry')).toBeFocused()
  gw.force.clear()
  await page.keyboard.press('Enter')
  await expect(row(page, 'phone-menu-halt')).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-testid="phone-menu"]') !== null)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menuButton(page)).toBeFocused()

  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.reload()
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect.poll(() => gw.calls.filter((c) => c.path === '/api/v1/status').length).toBeGreaterThan(3)
  gw.force.clear()
  await comeBack(page)
  await menuButton(page).click()
  await expect(row(page, 'phone-menu-halt')).toBeVisible()
})

test('when the status goes away under an open sheet, the focus goes to the menu button', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  await menuButton(page).click()
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.waitForTimeout(100)
  // Another call of the open sheets reads the status again and it fails without keeping the session.
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('target-cancel-confirm').click()
  await expect(page.getByTestId('cancel-accepted')).toBeVisible()
  await expect(page.getByTestId('phone-menu')).toBeHidden()
  await expect(menuButton(page)).toBeFocused()
})

test('reads the status once for each tab change, for the menu and the warning line together', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  const reads = () => gw.calls.filter((c) => c.path === '/api/v1/status').length
  await expect(page.getByTestId('phone-warning')).toBeVisible()
  for (const tab of ['lab', 'forecast', 'market']) {
    await page.waitForTimeout(150)
    const before = reads()
    await page.getByTestId(`tab-${tab}`).click()
    await expect.poll(reads).toBe(before + 1)
    await page.waitForTimeout(250)
    expect(reads(), tab).toBe(before + 1)
  }
})

test('leaves the menu when the address changes', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  await page.getByTestId('tab-lab').click()
  await menuButton(page).click()
  await row(page, 'phone-menu-halt').click()
  await page.goBack()
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect(page.getByTestId('halt-sheet')).toBeHidden()
  await expect(page.getByTestId('phone-menu')).toBeHidden()
  await expect(menuButton(page)).toBeFocused()
})

test('the settings opened from the menu leave with it on Back', async ({ page }) => {
  await open(page, freshGateway(), '#/lab')
  await page.getByTestId('tab-market').click()
  await menuButton(page).click()
  await row(page, 'phone-menu-settings').click()
  await expect(page.getByTestId('menu-settings-screen')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/#\/lab$/)
  await expect(page.getByTestId('menu-settings-screen')).toHaveCount(0)
  await expect(page.getByTestId('phone-menu')).toBeHidden()
  await expect(menuButton(page)).toBeFocused()
})

// A first status read that neither fails nor answers (Tailscale off: the fetch has no time limit). The menu can still ask
// again, and the newest read is the one that counts.
for (const [how, ask] of [
  ['opening the menu again', async (page: Page) => {
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('phone-menu')).toBeHidden()
    await menuButton(page).click()
  }],
  ['a return to the app', comeBack],
  ['the button that comes with a slow read', async (page: Page) => {
    await page.clock.fastForward(10_000)
    await page.getByTestId('phone-menu').getByTestId('slow-retry').click()
  }],
] as const) {
  test(`a first status read that hangs is read again by ${how}`, async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await useGateway(page, gw)
    let hanging = true
    let held = 0
    // after the gateway's catch-all route: the last one registered answers
    await page.route('**/api/v1/status', (route) => {
      if (!hanging) return route.fallback()
      held += 1
    })
    await page.goto('/#/market')
    await expect.poll(() => held).toBe(1)
    // Opening the menu asks again by itself: that read must hang too, or it would answer in place of the one under test.
    await menuButton(page).click()
    await expect(page.getByTestId('phone-menu')).toContainText('상태를 읽는 중입니다.')
    await expect.poll(() => held).toBe(2)
    hanging = false
    await ask(page)
    await expect(row(page, 'phone-menu-halt')).toBeVisible()
    await expect(page.getByTestId('phone-menu')).not.toContainText('상태를 읽는 중입니다.')
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-testid="phone-menu"]') !== null)).toBe(true)
  })
}

test('a retry that hangs can be tried again once it is slow', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await useGateway(page, gw)
  let hanging = false
  let held = 0
  await page.route('**/api/v1/status', (route) => {
    if (!hanging) return route.fallback()
    held += 1
  })
  await page.goto('/#/market')
  await menuButton(page).click()
  await expect(page.getByTestId('menu-unread')).toBeVisible()
  // The read that opening the menu asked for has ended.
  await expect(page.getByTestId('menu-retry')).toHaveText('다시 시도')
  hanging = true
  await page.getByTestId('menu-retry').click()
  await expect.poll(() => held).toBeGreaterThan(0)
  await expect(page.getByTestId('menu-retry')).toHaveText('다시 읽는 중')
  hanging = false
  gw.force.clear()
  await page.clock.fastForward(10_000)
  await page.getByTestId('phone-menu').getByTestId('slow-retry').click()
  await expect(row(page, 'phone-menu-halt')).toBeVisible()
})
