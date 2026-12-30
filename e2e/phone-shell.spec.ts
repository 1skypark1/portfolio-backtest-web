// The phone frame (#157, #182): four tabs, a head with 내 메뉴 over each, the warning line on every tab but home, and the
// sheets. A phone is an app container narrower than 768; from 768 the six tabs stay.

import type { Locator, Page } from '@playwright/test'
import { documentText } from '../src/features/forecast/planDocument'
import { EMPTY_FORM, type ForecastForm } from '../src/features/forecast/planModel'
import { freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { expect, test } from './fixtures'
import { faintText } from './contrast'
import { overflowOffenders } from './overflow'

const PHONE = { width: 390, height: 844 }
test.use({ viewport: PHONE, hasTouch: true })

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
  // Heavy tabs mount on their first visit, so this waits for the screen the address opens, not for the lab behind it.
  await page.waitForSelector('[data-testid="account"], [data-testid="phone-market-list"], [data-testid="display"]', { timeout: 20_000, state: 'attached' })
}

const phoneTabs = (page: Page) => page.locator('.nav__list button')
const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-testid]:not(dialog):not([data-testid="app"])')?.getAttribute('data-testid') ?? document.activeElement?.tagName)
/** A row of 내 메뉴: the menu is opened first when it is not. */
const menuRow = async (page: Page, id: string) => {
  if (!(await page.getByTestId('phone-menu').isVisible())) await page.getByTestId('phone-menu-open').click()
  return page.getByTestId(id).getByRole('button')
}

test('has four tabs, starts at home and keeps the old addresses', async ({ page }) => {
  await open(page, freshGateway())
  await expect(phoneTabs(page)).toHaveText(['홈', '시장', '백테스트', '전망'])
  await expect(page.getByTestId('home')).toBeVisible()
  await expect(page.getByTestId('tab-home')).toHaveAttribute('aria-current', 'page')
  for (const [address, tab, screen] of [['#/lab', 'lab', 'lab'], ['#/forecast', 'forecast', 'forecast'], ['#/rebalance', 'home', 'home'], ['#/log', 'home', 'log'], ['#/market', 'market', 'phone-market-list']] as const) {
    await page.goto(`/${address}`)
    await expect(page.getByTestId(screen), address).toBeVisible()
    await expect(page.getByTestId(`tab-${tab}`), address).toHaveAttribute('aria-current', 'page')
  }
})

test('has 내 메뉴 on every tab, at the top right, and a halt from it is one press and a question away', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const button = page.getByTestId('phone-menu-open')
  const home = (await button.boundingBox())!
  for (const tab of ['market', 'lab', 'forecast']) {
    await page.getByTestId(`tab-${tab}`).click()
    await expect(button, tab).toHaveCount(1)
    expect((await button.boundingBox())!, tab).toEqual(home)
    await button.click()
    await expect(page.getByTestId('phone-menu-halt'), tab).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('phone-menu'), tab).toBeHidden()
    await expect(button, tab).toBeFocused()
  }
  await button.click()
  await page.getByTestId('phone-menu-halt').getByRole('button').click()
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('menu-halted')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('phone-warning')).toContainText('주문 정지됨')
})

test('signing out from another tab leaves the focus on the menu button', async ({ page }) => {
  await open(page, freshGateway(), '#/market')
  await page.getByTestId('phone-menu-open').click()
  await page.getByTestId('phone-menu-logout').getByRole('button').click()
  await expect(page.getByTestId('phone-menu')).toBeHidden()
  await expect(page.getByTestId('phone-menu-open')).toBeFocused()
})

test('says so when a halt from another tab was taken and the status cannot be read back', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  await page.getByTestId('phone-menu-open').click()
  await page.getByTestId('phone-menu-halt').getByRole('button').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-sheet')).toContainText('정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('halt-accepted')).toContainText('정지 요청은 받아들여졌습니다')
})

test('the head is a 28px title that folds to a 17px bar once the screen is scrolled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await open(page, freshGateway(), '#/market')
  const head = page.getByTestId('phone-head')
  await expect(head).toHaveText('시장')
  await expect(head.locator('.phead__title')).toHaveCSS('font-size', '28px')
  await page.getByTestId('market').evaluate((el) => (el.scrollTop = 200))
  await expect(head.locator('.phead__title')).toHaveCSS('font-size', '17px')
  await expect(head).toHaveAttribute('data-collapsed', 'true')
  expect((await head.boundingBox())!.height).toBe(52)
})

test('comes back to each tab where it was left', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await open(page, freshGateway(), '#/market')
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  const top = () => page.getByTestId('market').evaluate((el) => el.scrollTop)
  await page.getByTestId('market').evaluate((el) => (el.scrollTop = 200))
  await expect.poll(top).toBe(200)
  await page.getByTestId('tab-lab').click()
  await expect(page.getByTestId('lab')).toBeVisible()
  await page.getByTestId('tab-market').click()
  await expect.poll(top).toBe(200)
})

test('opens on the login screen without a session, while the market and the lab need none', async ({ page }) => {
  const gw = freshGateway()
  gw.session = false
  await open(page, gw)
  await expect(page.getByTestId('login')).toBeVisible()
  await expect(page.getByTestId('phone-menu-open')).not.toBeFocused()
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect(page.getByTestId('phone-warning')).toHaveCount(0)
  await page.getByTestId('tab-lab').click()
  await expect(page.getByTestId('display')).toBeVisible()
  await page.getByTestId('phone-menu-open').click()
  await expect(page.getByTestId('phone-menu-settings')).toBeVisible()
})

for (const [name, width, size] of [['at 320', 320, '100%'], ['at the doubled text size', 390, '200%']] as const) {
  test(`the warning line wraps what it says instead of cutting it, ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    setHalted(gw)
    gw.account = { ...gw.account, stale: true }
    await open(page, gw, '#/market')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    const line = page.getByTestId('phone-warning')
    // The fixture's plan is short of dollars and from before the halt: the line does not call for it (#197).
    await expect(line).toContainText('주문 정지됨 · 오래된 데이터')
    await expect(line).not.toContainText('달러 부족')
    const cut = await line.locator('.pwarn__text').evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])
    expect(cut.every((over) => over <= 1), `cut by ${cut}`).toBe(true)
    expect(await overflowOffenders(page)).toEqual([])
  })
}

test('a phone width between 767 and 768 draws the phone screens with their styles', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 })
  await open(page, freshGateway())
  await page.addStyleTag({ content: '.app { width: 767.5px !important; max-width: 767.5px !important }' })
  await page.getByTestId('tab-home').click()
  await expect(page.getByTestId('app')).toHaveAttribute('data-phone', 'true')
  await expect(page.locator('.phome__state .pstate__icon')).toHaveCSS('width', '40px')
  await expect(page.locator('.phome__state')).toHaveCSS('padding-left', '16px')
  await (await menuRow(page, 'phone-menu-settings')).click()
  await expect(page.locator('.settings[open]').last()).toHaveCSS('margin-bottom', '0px')
  await expect(page.locator('.settings[open] .sheet-grab').last()).toBeVisible()
})

test('a rebalance notification shows the orders, and the log address still opens', async ({ page }) => {
  await open(page, freshGateway(), '#/rebalance')
  await expect(page.getByTestId('leg-row').first()).toBeVisible()
  await expect(page.getByTestId('tab-home')).toHaveAttribute('aria-current', 'page')
  await (await menuRow(page, 'phone-menu-log')).click()
  await expect(page.getByTestId('log')).toBeVisible()
  await expect(page.getByTestId('phone-head').getByRole('heading', { name: '기록' })).toBeFocused()
  await page.goto('/#/log')
  await page.reload()
  await expect(page.getByTestId('log')).toBeVisible()
  await page.getByTestId('log-back').click()
  await expect(page.getByTestId('home')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
})

test('says a halt and a short on every tab but home, and the line leads home', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  gw.account = { ...gw.account, stale: true }
  await open(page, gw)
  await expect(page.getByTestId('home')).toBeVisible()
  await expect(page.getByTestId('phone-warning')).toHaveCount(0)
  for (const tab of ['market', 'lab']) {
    await page.getByTestId(`tab-${tab}`).click()
    await expect(page.getByTestId('phone-warning')).toContainText('주문 정지됨')
    await expect(page.getByTestId('phone-warning')).toContainText('오래된 데이터')
  }
  await page.getByTestId('phone-warning').click()
  await expect(page.getByTestId('home')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('tab-home')

  gw.status = freshGateway().status
  gw.account = freshGateway().account
  // The plan of the examples is open and unfunded.
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('phone-warning')).toContainText('달러 부족')
})

test('takes no room when nothing is wrong', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.funded = true
  await open(page, gw, '#/market')
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect.poll(() => gw.calls.filter((c) => c.path === '/api/v1/account').length).toBeGreaterThan(0)
  await expect(page.getByTestId('phone-warning')).toHaveCount(0)
  expect(await page.locator('.view').evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe((await page.getByTestId('phone-head').boundingBox())!.height)
})

/** Pulls the element's middle down by `distance` with a mouse, which raises the pointer events a finger does. */
async function pull(page: Page, selector: string, distance: number): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + distance, { steps: 5 })
  await page.mouse.up()
}

test('the settings are a screen of the menu sheet: four ways close it, back returns to the row', async ({ page }) => {
  await open(page, freshGateway())
  const sheet = page.getByTestId('phone-menu')
  const settings = page.getByTestId('menu-settings-screen')
  const openIt = async () => {
    await (await menuRow(page, 'phone-menu-settings')).click()
    await expect(settings).toBeVisible()
    // Wait out the slide up.
    await expect.poll(() => sheet.evaluate((el) => Math.round(window.innerHeight - el.getBoundingClientRect().bottom))).toBe(0)
  }
  const closed = async () => {
    await expect(sheet).toBeHidden()
    await expect.poll(() => focused(page)).toBe('phone-menu-open')
  }
  await openIt()
  const box = (await sheet.boundingBox())!
  expect([Math.round(box.x), Math.round(box.width)]).toEqual([0, PHONE.width])
  await sheet.getByRole('button', { name: '닫기', exact: true }).click()
  await closed()
  await openIt()
  await page.keyboard.press('Escape')
  await closed()
  await openIt()
  await page.mouse.click(PHONE.width / 2, 20)
  await closed()
  await openIt()
  await pull(page, '[data-testid="phone-menu"] .sheet-grab', 30)
  await expect(settings, 'a short pull snaps back').toBeVisible()
  await pull(page, '[data-testid="phone-menu"] .sheet-grab', 140)
  await closed()
  await openIt()
  await sheet.getByRole('button', { name: '뒤로', exact: true }).click()
  await expect.poll(() => focused(page)).toBe('phone-menu-settings')
})

test('a sheet opened by a press has the focus on its title, with no ring, and Tab moves on with one', async ({ page }) => {
  await open(page, freshGateway())
  const ring = () => page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)
  const held = () => page.evaluate(() => document.activeElement?.textContent)

  await page.getByTestId('phone-menu-open').click()
  await expect.poll(held).toBe('내 메뉴')
  expect(await ring()).toBe('none')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('phone-menu-log').getByRole('button')).toBeFocused()
  expect(await ring()).not.toBe('none')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('phone-menu-open')).toBeFocused()

  await page.getByTestId('phone-menu-open').click()
  await page.getByTestId('phone-menu-target').getByRole('button').click()
  await page.getByTestId('target-open').click()
  await expect.poll(held).toBe('목표 변경')
  expect(await ring()).toBe('none')
  const mark = page.getByRole('button', { name: '목표 변경 설명', exact: true })
  await mark.click()
  await expect(page.locator('.tip__title')).toBeFocused()
  expect(await ring()).toBe('none')
  await page.keyboard.press('Escape')
  await expect(mark).toBeFocused()
})

test('the target dialog and the "?" sheet close by a pull as well', async ({ page }) => {
  await open(page, freshGateway())
  await expect((await menuRow(page, 'phone-menu-logout')), 'signing out stays reachable on the phone').toBeVisible()
  await (await menuRow(page, 'phone-menu-target')).click()
  const sheet = page.getByTestId('phone-menu')
  // The new screen gives its title the focus at once, when the pressed row goes, and again a frame after the press. A button
  // focused between the two loses it to the title, which then gets the Enter.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)))
  await page.getByTestId('target-open').focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByTestId('target-dialog')
  await expect(dialog).toBeVisible()
  await sheet.getByRole('button', { name: '뒤로', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('target-open')
  await page.getByTestId('target-open').click()
  // The sheet grows when the target arrives, and its grabber goes up with it.
  await expect(page.getByTestId('target-symbol').first()).toHaveValue(/./)
  await pull(page, '[data-testid="phone-menu"] .sheet-grab', 140)
  await expect(sheet).toBeHidden()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')

  await page.goto('/#/log')
  await page.reload()
  await (await menuRow(page, 'phone-menu-contribution')).click()
  const mark = page.getByRole('button', { name: '추가 자금 계산 설명' })
  await mark.click()
  await expect(page.locator('.tip__pop')).toBeVisible()
  await pull(page, '.tip__title', 140)
  await expect(page.locator('.tip__pop')).toHaveCount(0)
  await expect(mark).toBeFocused()
})

test('a sheet does not slide when motion is reduced', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, freshGateway())
  await (await menuRow(page, 'phone-menu-settings')).click()
  expect(await page.getByTestId('phone-menu').evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
})

test('keeps the six tabs from 768, with no warning line', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await page.setViewportSize({ width: 768, height: 1024 })
  await open(page, gw)
  await expect(phoneTabs(page)).toHaveText(['홈', '시장', '리밸런스', '백테스트', '전망', '기록'])
  await expect(page.getByTestId('tab-lab')).toHaveAttribute('aria-current', 'page')
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('market-table')).toBeVisible()
  await expect(page.getByTestId('phone-warning')).toHaveCount(0)
  await expect(page.getByTestId('phone-head')).toHaveCount(0)
  expect(gw.calls).toEqual([])
})

for (const width of [320, 390, 402]) {
  test(`does not overflow sideways and every press area of the frame is 44px at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    setHalted(gw)
    gw.account = { ...gw.account, stale: true }
    await open(page, gw)
    for (const at of ['home', 'rebalance', 'log', 'market', 'lab', 'forecast']) {
      await page.goto(`/#/${at}`)
      await expect(page.getByTestId(`tab-${at === 'market' || at === 'lab' || at === 'forecast' ? at : 'home'}`)).toHaveAttribute('aria-current', 'page')
      if (at !== 'home' && at !== 'rebalance') await expect(page.getByTestId('phone-warning')).toBeVisible()
      expect(await overflowOffenders(page), at).toEqual([])
      const small = await page.locator('.nav__list button, .phmenu__open, .pwarn').evaluateAll((els) =>
        els.filter((el) => el.getBoundingClientRect().height < 44 || el.getBoundingClientRect().width < 44).map((el) => el.textContent),
      )
      expect(small, at).toEqual([])
    }
    // The settings open from the account screens' links.
    await page.getByTestId('tab-home').click()
    await (await menuRow(page, 'phone-menu-settings')).click()
    const low = await page.getByTestId('settings').locator('button, label').evaluateAll((els) =>
      els.filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 44 && !el.classList.contains('tip__btn')).map((el) => el.textContent),
    )
    expect(low).toEqual([])
  })
}

test('keeps the settings button of the lab and forecast displays from 768', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  for (const at of ['lab', 'forecast']) {
    await page.goto(`/#/${at}`)
    await expect(page.getByRole('button', { name: '설정 열기' })).toBeVisible()
  }
})

/** A synthetic life plan, so that the future screen has a result and its sheets. */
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
 * The app at a width: a fraction of a pixel cannot be a viewport, so the app element is narrowed after it is up. The
 * clock stands before the example plan's cutoff, so that the steps to place it are on the screen too.
 */
async function openAt(page: Page, width: number, gw = freshGateway()): Promise<void> {
  await page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z'))
  await page.setViewportSize({ width: Math.ceil(width), height: 900 })
  await open(page, gw)
  // After the fake gateway's routes, so that this one answers for the life plan.
  await page.route('**/api/v1/life-plan*', (route) => route.fulfill({ json: { version: 1, plan: JSON.parse(documentText(PLAN, '2000-01')) as object } }))
  if (!Number.isInteger(width)) await page.addStyleTag({ content: `.app { width: ${width}px !important; max-width: ${width}px !important }` })
  await page.getByTestId('tab-home').click()
  // A halted home has the plan folded away.
  await expect(page.getByTestId('leg-row').first().or(page.getByTestId('halt-plan-toggle'))).toBeVisible()
}

/** Home, the market, the lab's past and future, and a sheet of each: `check` runs on every one. */
async function everyScreen(page: Page, check: (where: string) => Promise<void>): Promise<void> {
  const sheet = async (where: string, opener: Locator): Promise<void> => {
    await opener.click()
    await expect(page.locator('dialog[open]').last()).toBeVisible()
    await check(where)
    await page.keyboard.press('Escape')
  }
  // A halt folds the plan from before it away (#184): read it unfolded.
  const fold = page.getByTestId('halt-plan-toggle')
  if (await fold.isVisible()) await fold.click()
  await check('home')
  await sheet('total', page.getByTestId('home-total-open'))
  await sheet('plan', page.getByTestId('plan-open'))
  await sheet('position', page.getByTestId('position-row').first().getByRole('button'))
  await sheet('menu', page.getByTestId('phone-menu-open'))
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await check('market')
  await sheet('asset', page.locator('[data-testid^="phone-market-row-"]').first().getByRole('button'))
  await page.getByTestId('tab-lab').click()
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
  await check('lab')
  await sheet('conditions', page.getByTestId('phone-row-conditions').getByRole('button'))
  await sheet('picker', page.getByTestId('phone-row-picker').getByRole('button'))
  await sheet('evidence', page.getByTestId('phone-actual-share'))
  await page.getByTestId('phone-row-weights').getByRole('button').click()
  await expect(page.getByTestId('phone-weights')).toBeVisible()
  await check('weights')
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-forecast').click()
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-earliest')).not.toHaveText('찾는 중', { timeout: 60_000 })
  await check('forecast')
  for (const id of ['assumptions', 'save', 'limits']) await sheet(id, page.getByTestId(`phone-row-${id}`).getByRole('button').first())
}

test('at 767.5 a "?" opens as the phone sheet it is', async ({ page }) => {
  await openAt(page, 767.5)
  await page.getByTestId('tab-lab').click()
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
  await page.getByTestId('phone-actual-share').click()
  await page.getByRole('button', { name: '종목별 데이터 수준 타임라인 설명' }).click()
  const box = page.locator('.tip__pop')
  await expect(box).toHaveCSS('position', 'fixed')
  await expect(page.locator('.tip__scrim')).toBeVisible()
  await expect(box.locator('.tip__title')).toHaveCSS('touch-action', 'none')
})

for (const width of [507, 694, 767.5]) {
  test(`the phone screens and their sheets do not overflow sideways at ${width}`, async ({ page }) => {
    test.setTimeout(120_000)
    await openAt(page, width)
    await expect(page.getByTestId('app')).toHaveAttribute('data-phone', 'true')
    await everyScreen(page, async (where) => expect(await overflowOffenders(page), where).toEqual([]))
  })
}

/** Every text of the screen, and of the first "?" on it once that is open. */
async function faintWithHelp(page: Page, where: string): Promise<void> {
  expect(await faintText(page, '[data-testid="app"]', 4.5, 3), where).toEqual([])
  const top = page.locator('dialog[open]')
  const scope = (await top.count()) > 0 ? top.last() : page.getByTestId('app')
  const help = scope.getByRole('button', { name: / 설명$/ }).filter({ visible: true })
  if ((await help.count()) === 0) return
  await help.first().click()
  await expect(page.locator('.tip__pop')).toBeVisible()
  expect(await faintText(page, '.tip__pop'), `${where}, "?" open`).toEqual([])
  await page.keyboard.press('Escape')
  await expect(page.locator('.tip__pop')).toHaveCount(0)
}

/** A halt over a matched sell and a funded buy, so that the red card carries both price colours and the matched one. */
function halted(): FakeGateway {
  const gw = freshGateway()
  setHalted(gw)
  gw.plan.plan.funded = true
  gw.plan.plan.legs = [{ ...gw.plan.plan.legs[0], legNo: 1, symbol: 'BBB', side: 'SELL', match: 'matched' }, { ...gw.plan.plan.legs[0], legNo: 2 }]
  return gw
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const [state, gw] of [['with a plan', freshGateway], ['halted', halted]] as const) {
    test(`the phone screens stay readable ${state}, in ${colorScheme}`, async ({ page }) => {
      test.setTimeout(120_000)
      await page.emulateMedia({ colorScheme })
      await openAt(page, 390, gw())
      await everyScreen(page, (where) => faintWithHelp(page, where))
    })
  }
}

test('the phone screens do not overflow sideways at the doubled text size', async ({ page }) => {
  test.setTimeout(120_000)
  await openAt(page, 390)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await everyScreen(page, async (where) => expect(await overflowOffenders(page), where).toEqual([]))
})
