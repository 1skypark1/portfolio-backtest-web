// 내 메뉴 on a phone (#159): the log, the target, the extra funds, the notification, the settings, the ledger, halting and
// signing out. Fake gateway (synthetic examples) only.

import type { Locator, Page, Route } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway, withSell } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { drawLate, expect, test } from './fixtures'
import { faintText } from './contrast'
import { overflowOffenders } from './overflow'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-testid]:not(dialog):not([data-testid="app"])')?.getAttribute('data-testid') ?? document.activeElement?.tagName)
const row = (page: Page, id: string) => page.getByTestId(id).getByRole('button')
const menu = (page: Page) => page.getByTestId('phone-menu')
const openMenu = async (page: Page) => {
  await page.getByTestId('phone-menu-open').click()
  await expect(menu(page)).toBeVisible()
}

test('holds everything, and closing gives the focus back to the button that opened it', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  for (const id of ['log', 'target', 'contribution', 'settings', 'halt', 'logout']) await expect(row(page, `phone-menu-${id}`)).toBeVisible()
  await expect(menu(page).getByTestId('push')).toBeVisible()
  await expect(menu(page).getByTestId('menu-ledger')).toContainText('정상')
  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  expect(await focused(page)).toBe('phone-menu-open')
})

const SCREENS = [['target', 'target-sheet', '목표 비중'], ['contribution', 'contribution-sheet', '추가 자금 계산'], ['halt', 'halt-sheet', '주문 정지'], ['settings', 'menu-settings-screen', '설정'], ['ledger', 'ledger-sheet', '장부']] as const
const back = (page: Page) => menu(page).getByRole('button', { name: '뒤로', exact: true })
const closeButton = (page: Page) => menu(page).getByRole('button', { name: '닫기', exact: true })
const title = (page: Page) => menu(page).locator('.settings__title')

test('a screen takes the place of the list in the same sheet, and back returns to the row that was pressed', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await expect(back(page)).toHaveCount(0)
  for (const [id, screen, name] of SCREENS) {
    await row(page, `phone-menu-${id}`).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(screen)).toBeVisible()
    await expect(title(page)).toHaveText(name)
    await expect(title(page)).toBeFocused()
    await expect(closeButton(page)).toBeVisible()
    await expect(page.locator('dialog[open]')).toHaveCount(1)
    await expect(page.getByTestId('phone-menu-logout')).toHaveCount(0)
    await back(page).click()
    await expect(page.getByTestId(screen)).toHaveCount(0)
    await expect.poll(() => focused(page), { message: id }).toBe(`phone-menu-${id}`)
    await expect(title(page)).toHaveText('내 메뉴')
  }
})

for (const [name, leave] of [
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
  ['닫기', (page: Page) => closeButton(page).click()],
  ['pulling down', async (page: Page) => {
    const box = (await title(page).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 120, { steps: 4 })
    await page.mouse.up()
  }],
] as const) {
  test(`${name} closes the whole sheet from a screen, and the focus goes to the menu button`, async ({ page }) => {
    await open(page, freshGateway())
    await openMenu(page)
    await row(page, 'phone-menu-ledger').click()
    await leave(page)
    await expect(menu(page)).toBeHidden()
    await expect.poll(() => focused(page)).toBe('phone-menu-open')
    await openMenu(page)
    await expect(title(page)).toHaveText('내 메뉴')
  })
}

test('the notification is a switch only while it is off; once on it says so, with how to turn it off behind "?"', async ({ page }) => {
  await page.addInitScript(() => {
    let permission = 'default'
    Object.defineProperty(Notification, 'permission', { get: () => permission })
    Notification.requestPermission = async () => (permission = 'granted') as NotificationPermission
    let current: PushSubscription | null = null
    PushManager.prototype.getSubscription = async () => current
    PushManager.prototype.subscribe = async () => {
      const json = { endpoint: 'https://push.test/endpoint', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }
      current = { endpoint: json.endpoint, toJSON: () => json } as unknown as PushSubscription
      return current
    }
  })
  const gw = freshGateway()
  // An uncompressed P-256 point in base64url: 0x04 and 64 more bytes.
  gw.pushKey = btoa(String.fromCharCode(4, ...Array.from({ length: 64 }, (_, i) => i + 1))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  await open(page, gw)
  await openMenu(page)
  const row = menu(page).getByTestId('push')
  const drawn = () => row.evaluate((el) => getComputedStyle(el, '::after').content)
  await expect(menu(page).getByTestId('push-toggle')).toBeVisible()
  await menu(page).getByTestId('push-toggle').click()
  await expect(row).toHaveAttribute('data-state', 'on')
  await expect(menu(page).getByTestId('push-toggle')).toHaveCount(0)
  expect(await drawn(), 'no picture of a switch that cannot be pressed').toBe('none')
  const said = menu(page).getByTestId('push-state')
  await expect(said).toHaveText('켜짐')
  expect((await said.boundingBox())!.width).toBeGreaterThan(20)
  await expect(row.getByRole('button', { name: '알림 끄기 설명' })).toBeVisible()
  await expect.poll(() => focused(page)).toBe('push')
})

test('extra funds: typing survives the plan arriving late (F66)', async ({ page }) => {
  const gw = freshGateway()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await useGateway(page, gw)
  await page.route('**/api/v1/plans/current', async (route) => {
    await held
    await route.fallback()
  })
  await page.goto('/')
  await openMenu(page)
  await row(page, 'phone-menu-contribution').click()
  const input = page.getByTestId('contribution-usd')
  await input.click()
  await page.keyboard.type('12')
  release()
  await expect(page.getByTestId('leg-row').first()).toBeAttached()
  await page.keyboard.type('3')
  await expect(input).toHaveValue('123')
  await expect(input).toBeFocused()
  await page.getByTestId('contribution-submit').click()
  await expect(page.getByTestId('contribution-result')).toContainText('123')
})

test('halting asks once more, says what stays and where it resumes, and then shows who, when and the code', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await expect(row(page, 'phone-menu-halt')).toContainText('주문 정지')
  await row(page, 'phone-menu-halt').click()
  const sheet = page.getByTestId('halt-sheet')
  await expect(sheet).toContainText('이미 낸 주문은 토스에 그대로 남습니다')
  await expect(sheet).toContainText('재개는 Mac에서만')
  await back(page).click()
  expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(0)
  await expect.poll(() => focused(page)).toBe('phone-menu-halt')
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(sheet).toBeHidden()
  const halted = page.getByTestId('menu-halted')
  await expect(halted).toContainText('정지한 쪽: 폰')
  await expect(halted).toContainText('폰이나 Mac에서 정지함')
  await expect.poll(() => focused(page)).toBe('menu-halted')
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
  expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(1)
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the halted card of the menu is red and readable, in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    const gw = freshGateway()
    setHalted(gw)
    await open(page, gw)
    await openMenu(page)
    const card = page.getByTestId('menu-halted')
    await expect(card).toContainText('주문 정지됨')
    expect(await card.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(colorScheme === 'light' ? 'rgb(255, 236, 235)' : 'rgb(58, 20, 22)')
    expect(await faintText(page, '[data-testid="menu-halted"]')).toEqual([])
  })
}

test('a halt that fails says so and stays in the question', async ({ page }) => {
  const gw = freshGateway()
  gw.force.set('POST /api/v1/halt', { status: 500 })
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(menu(page).getByTestId('halt-failed')).toBeVisible()
  await expect(page.getByTestId('halt-sheet')).toBeVisible()
  await expect(page.getByTestId('halt-confirm')).toHaveText('지금 정지')
})

test('a waiting target change is on the home, and is cancelled or kept from its sheet', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const notice = page.getByTestId('home-target-pending')
  await notice.click()
  const sheet = page.getByTestId('target-sheet')
  await expect(sheet).toContainText('적용 중')
  await page.getByTestId('target-cancel').click()
  await expect.poll(() => focused(page)).toBe('target-keep')
  await page.getByTestId('target-keep').click()
  await expect.poll(() => focused(page)).toBe('target-cancel')
  await page.getByTestId('target-cancel').click()
  await page.getByTestId('target-cancel-confirm').click()
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('target-open')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect.poll(() => focused(page)).toBe('home-status')
  expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(1)
})

test('the target change is a screen with back and close, goes back to its button, and names where to cancel', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  const dialog = page.getByTestId('target-dialog')
  await dialog.getByRole('button', { name: '목표 변경 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('내 메뉴 › 목표 비중에서 취소')
  await page.keyboard.press('Escape')
  await expect(title(page)).toHaveText('목표 변경')
  await expect(closeButton(page)).toBeVisible()
  await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toHaveCount(0)
  await back(page).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('target-open')
  await expect(title(page)).toHaveText('목표 비중')
})

test('signing out leaves the login screen, the menu with the settings, and the focus on its button', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
  await expect(menu(page)).toBeHidden()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
  await openMenu(page)
  await expect(row(page, 'phone-menu-settings')).toBeVisible()
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
})

test('a ledger that needs a look is on the home and in the menu', async ({ page }) => {
  const gw = freshGateway()
  gw.status = { ...gw.status, ledger: { ...gw.status.ledger, reconcileOk: false } }
  await open(page, gw)
  await page.getByTestId('home-ledger').click()
  await expect(page.getByTestId('menu-ledger')).toContainText('확인 필요')
})

for (const width of [320, 390, 402]) {
  test(`the menu and its sheets do not overflow sideways and every press area is 44px at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    gw.target = JSON.parse(JSON.stringify(examples.target))
    await open(page, gw)
    const small = () =>
      page.evaluate(() =>
        // The mark of a "?" is 16px by design; it takes the press in a 44px area (help-tips.spec.ts).
        [...document.querySelectorAll('dialog[open] button:not(.tip__btn), dialog[open] input, dialog[open] select, dialog[open] summary')]
          .map((el) => ({ name: el.textContent, h: (el.closest('.field__box') ?? el).getBoundingClientRect().height }))
          .filter((e) => e.h > 0 && e.h < 43.5),
      )
    await openMenu(page)
    expect(await overflowOffenders(page), 'menu').toEqual([])
    expect(await small(), 'menu').toEqual([])
    for (const [id, screen] of SCREENS) {
      await row(page, `phone-menu-${id}`).click()
      await expect(page.getByTestId(screen)).toBeVisible()
      if (id === 'target') await expect(page.getByTestId('target-pending')).toBeVisible()
      expect(await overflowOffenders(page), id).toEqual([])
      expect(await small(), id).toEqual([])
      if (id === 'target') {
        await page.getByTestId('target-open').click()
        await expect(page.getByTestId('target-symbol').first()).toBeVisible()
        expect(await overflowOffenders(page), 'change').toEqual([])
        expect(await small(), 'change').toEqual([])
        await back(page).click()
      }
      await back(page).click()
    }
  })
}

test('a halted menu keeps no halt row', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw, { haltedBy: 'owner-mac' })
  await open(page, gw, '#/log')
  await openMenu(page)
  await expect(page.getByTestId('menu-halted')).toContainText('정지한 쪽: Mac')
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
})

const NEW_PENDING = () => {
  const gw = freshGateway()
  return { ...gw.target.pending, targetHashPrefix: 'feedfeed', assets: [{ symbol: 'NEW', weightBp: 10000 }] }
}

test('the target sheet reads the status and the target again when it opens', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await expect(page.getByTestId('home-target-pending')).toBeVisible()
  await openMenu(page)
  gw.target = { ...gw.target, pending: NEW_PENDING() }
  const statusReads = callsTo(gw, 'GET', '/api/v1/status').length
  await row(page, 'phone-menu-target').click()
  await expect(page.getByTestId('target-pending')).toContainText('NEW')
  await expect.poll(() => callsTo(gw, 'GET', '/api/v1/status').length).toBeGreaterThan(statusReads)
})

/** The example change, cancelled and proposed again a day later: the same contents, so the same hash. */
const AGAIN = () => ({ ...freshGateway().target.pending, effectiveAt: '2000-01-07T14:30:00.000Z' })
const asked = (pending: Record<string, string>) => `?${new URLSearchParams({ targetHashPrefix: pending.targetHashPrefix!, effectiveAt: pending.effectiveAt! })}`

for (const [name, next, says] of [
  ['another change', NEW_PENDING, '대기 중인 변경이 바뀌었습니다'],
  ['the same change proposed again', AGAIN, '대기 중인 변경이 바뀌었습니다'],
  ['no change any more', () => null, '대기 중인 변경이 더 이상 없습니다'],
] as const) {
  test(`confirming a cancel when ${name} is waiting cancels nothing and shows that (#168)`, async ({ page }) => {
    const gw = freshGateway()
    const shown = gw.target.pending
    await open(page, gw)
    await page.getByTestId('home-target-pending').click()
    await page.getByTestId('target-cancel').click()
    await expect.poll(() => focused(page)).toBe('target-keep')
    const waiting = next()
    gw.target = { ...gw.target, pending: waiting }
    gw.status = { ...gw.status, targetPending: waiting && { effectiveAt: waiting.effectiveAt } }
    const reads = callsTo(gw, 'GET', '/api/v1/target').length
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('target-sheet').getByTestId('action-error')).toContainText(says)
    // It names the change it showed, and what waits is read only after the refusal.
    const sent = callsTo(gw, 'DELETE', '/api/v1/target/pending')
    expect(sent.map((c) => c.query)).toEqual([asked(shown)])
    expect(gw.calls.slice(0, gw.calls.indexOf(sent[0]!)).filter((c) => c.method === 'GET' && c.path === '/api/v1/target')).toHaveLength(reads)
    expect(gw.target.pending).toEqual(waiting)
    await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
    if (waiting) {
      if (waiting.targetHashPrefix === 'feedfeed') await expect(page.getByTestId('target-pending')).toContainText('NEW')
      await expect.poll(() => focused(page)).toBe('target-cancel')
      // The change now on the screen can be cancelled.
      await page.getByTestId('target-cancel').click()
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')[1]!.query).toBe(asked(waiting))
    } else {
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      await expect.poll(() => focused(page)).toBe('target-open')
    }
  })
}

for (const refused of [true, false]) {
  test(`the focus comes back after a ${refused ? 'refused' : 'taken'} cancel drawn later than the next frame (#201)`, async ({ page }) => {
    await drawLate(page)
    const gw = freshGateway()
    await open(page, gw)
    // The answer comes once every message sent before it is through, so that none of them draws it early.
    await page.route('**/api/v1/target/pending?*', async (route) => {
      await new Promise((done) => setTimeout(done, 400))
      await route.fallback()
    })
    await page.getByTestId('home-target-pending').click()
    await page.getByTestId('target-cancel').click()
    await expect.poll(() => focused(page)).toBe('target-keep')
    if (refused) gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed' } }
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
    await expect.poll(() => focused(page)).toBe(refused ? 'target-cancel' : 'target-open')
  })
}

for (const [name, answer, says] of [
  ['is refused as malformed', (route: Route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_pending"}' }), 'invalid_pending'],
  ['loses its connection', (route: Route) => route.abort('internetdisconnected'), 'Mac에 연결하지 못했습니다'],
] as const) {
  test(`a cancel that ${name} says so and can be sent again (#168)`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw)
    await page.getByTestId('home-target-pending').click()
    const refuse = (route: Route) => (route.request().method() === 'DELETE' ? answer(route) : route.fallback())
    await page.route('**/api/v1/target/pending?*', refuse)
    await page.getByTestId('target-cancel').click()
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('action-error')).toContainText(says)
    await expect(page.getByTestId('target-pending')).toBeVisible()
    expect(gw.target.pending).not.toBeNull()
    // The question stays, so the same cancel can be sent again.
    await page.unroute('**/api/v1/target/pending?*', refuse)
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('target-pending')).toHaveCount(0)
    await expect(page.getByTestId('action-error')).toHaveCount(0)
  })
}

test('a halt that was accepted while the status cannot be read is said after the menu is closed too', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-sheet')).toContainText('정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다')
  await closeButton(page).click()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
  const card = page.getByTestId('home-status')
  await expect(card).toContainText('정지 요청은 받아들여졌습니다.')
  await expect(card).not.toContainText('할 일 없음')
  gw.force.clear()
  await card.getByTestId('retry').focus()
  await page.keyboard.press('Enter')
  await expect(card).toContainText('주문 정지됨')
  await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
})

const warning = (page: Page) => page.getByTestId('phone-warning')

test('the warning line knows a halt made in the menu, also while its own read fails', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.funded = true
  await open(page, gw, '#/log')
  await expect(page.getByTestId('log')).toBeVisible()
  await expect(warning(page)).toHaveCount(0)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-sheet')).toBeHidden()
  await expect(warning(page)).toContainText('주문 정지됨')
})

test('the warning line knows what the home saw: a halt, and its release', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await open(page, gw)
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.evaluate(() => void (window.location.hash = '#/market'))
  await expect(warning(page)).toContainText('주문 정지됨')
  gw.force.clear()
  gw.status = freshGateway().status
  await page.getByTestId('tab-home').click()
  await expect(page.getByTestId('home-status')).not.toContainText('주문 정지됨')
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect(page.getByText('주문 정지됨')).toHaveCount(0)
})

test('after signing out the warning line says nothing it knew', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await open(page, gw, '#/market')
  await expect(warning(page)).toContainText('주문 정지됨')
  await page.getByTestId('tab-home').click()
  await openMenu(page)
  await row(page, 'phone-menu-logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('phone-market-list')).toBeVisible()
  await expect(warning(page)).toHaveCount(0)
})

for (const width of [320, 390, 402]) {
  test(`what a failed read adds does not overflow sideways and its press areas are 44px at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    await open(page, gw)
    await expect(page.getByTestId('home-total')).toBeVisible()
    const retrySize = () => page.getByTestId('retry').evaluate((el) => [el.getBoundingClientRect().height >= 43.5, el.getBoundingClientRect().width >= 43.5])
    for (const path of ['status', 'account', 'plans/current']) gw.force.set(`GET /api/v1/${path}`, { status: 500 })
    await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByTestId('home-unread')).toBeVisible()
    expect(await overflowOffenders(page), 'unread home').toEqual([])
    expect(await retrySize(), 'unread home').toEqual([true, true])
    gw.force.clear()
    await page.getByTestId('retry').click()
    await expect(page.getByTestId('home-unread')).toHaveCount(0)
    await openMenu(page)
    await row(page, 'phone-menu-halt').click()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('accepted-retry')).toBeVisible()
    expect(await overflowOffenders(page), 'accepted halt').toEqual([])
    const again = await page.getByTestId('accepted-retry').evaluate((el) => [el.getBoundingClientRect().height >= 43.5, el.getBoundingClientRect().width >= 43.5])
    expect(again, 'accepted halt').toEqual([true, true])
  })
}

const comeBack = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
const tapped = (page: Page) => page.evaluate(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { pbl: 'notification' } })))

test('on the log a return reads the status for the menu, and leaves the log list as it was', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/log')
  await expect(page.getByTestId('log')).toBeVisible()
  await expect.poll(() => callsTo(gw, 'GET', '/api/v1/log').length).toBe(1)
  setHalted(gw, { haltedBy: 'owner-mac' })
  gw.status = { ...gw.status, ledger: { ...gw.status.ledger, reconcileOk: false } }
  await comeBack(page)
  await openMenu(page)
  await expect(page.getByTestId('menu-halted')).toContainText('정지한 쪽: Mac')
  await expect(page.getByTestId('menu-ledger')).toContainText('확인 필요')
  expect(callsTo(gw, 'GET', '/api/v1/log')).toHaveLength(1)
})

test('on the log a return that fails says the status is old', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/log')
  await expect(page.getByTestId('log')).toBeVisible()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await comeBack(page)
  await expect(page.getByTestId('status-unread')).toContainText('다시 읽지 못했습니다')
  await expect(page.getByTestId('log')).toBeVisible()
  gw.force.clear()
  await comeBack(page)
  await expect(page.getByTestId('status-unread')).toHaveCount(0)
})

test('a tapped notification closes a menu with nothing on it, and a return alone does not', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  const before = callsTo(gw, 'GET', '/api/v1/account').length
  await comeBack(page)
  await expect.poll(() => callsTo(gw, 'GET', '/api/v1/account').length).toBeGreaterThan(before)
  await expect(menu(page)).toBeVisible()
  await tapped(page)
  await expect(menu(page)).toBeHidden()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
})

for (const [id, screen] of SCREENS) {
  test(`a tapped notification leaves the ${id} screen of the menu alone`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw)
    await openMenu(page)
    await row(page, `phone-menu-${id}`).click()
    await expect(page.getByTestId(screen)).toBeVisible()
    const before = callsTo(gw, 'GET', '/api/v1/account').length
    await tapped(page)
    await expect.poll(() => callsTo(gw, 'GET', '/api/v1/account').length).toBeGreaterThan(before)
    await expect(page.getByTestId(screen)).toBeVisible()
    await expect(menu(page)).toBeVisible()
  })
}

test('a cancel that was accepted while the status cannot be read says so and keeps the sheet', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.waitForTimeout(100)
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('target-cancel-confirm').click()
  await expect(menu(page).getByTestId('cancel-accepted')).toContainText('목표 변경 취소 요청은 받아들여졌습니다')
  await expect(page.getByTestId('target-sheet')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('target-open')
  expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(1)
  await closeButton(page).click()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
  await expect(page.getByTestId('cancel-accepted')).toBeInViewport()
  gw.force.clear()
  await comeBack(page)
  await expect(page.getByTestId('cancel-accepted')).toHaveCount(0)
  await expect(page.getByTestId('home-total')).toBeVisible()
})

for (const width of [320, 390, 402]) {
  test(`what a reread and a failed one on the log add does not overflow sideways at ${width}`, async ({ page }) => {
    // Before the example plan's cutoff, so that its sheet is one that could still be placed.
    await page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z'))
    await page.setViewportSize({ width, height: 844 })
    const gw = withSell()
    gw.plan.plan.funded = false
    await open(page, gw)
    await expect(page.getByTestId('leg-row').first()).toBeVisible()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/v1/plans/current', async (route) => {
      await held
      await route.fallback()
    })
    await comeBack(page)
    await expect(page.getByTestId('home-status')).toContainText('다시 읽는 중')
    expect(await overflowOffenders(page), 'card being read').toEqual([])
    await page.getByTestId('plan-open').click()
    await expect(page.getByTestId('plan-reference')).toContainText('다시 읽는 중')
    expect(await overflowOffenders(page), 'sheet being read').toEqual([])
    release()
    await page.keyboard.press('Escape')
    await openMenu(page)
    await row(page, 'phone-menu-log').click()
    await expect(page.getByTestId('log')).toBeVisible()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await comeBack(page)
    await expect(page.getByTestId('status-unread')).toBeVisible()
    expect(await overflowOffenders(page), 'unread log').toEqual([])
    gw.force.clear()
    await comeBack(page)
    await page.getByTestId('log-back').click()
    await openMenu(page)
    await row(page, 'phone-menu-target').click()
    await page.getByTestId('target-cancel').click()
    await page.waitForTimeout(100)
    gw.force.set('GET /api/v1/status', { status: 500 })
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('cancel-accepted')).toBeVisible()
    expect(await overflowOffenders(page), 'accepted cancel').toEqual([])
    expect(await page.getByTestId('retry').evaluate((el) => el.getBoundingClientRect().height >= 43.5)).toBe(true)
  })
}

test('a form with unsaved input asks before it is thrown away', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await row(page, 'phone-menu-contribution').click()
  await page.getByTestId('contribution-usd').fill('12')
  for (const leave of [() => back(page).click(), () => closeButton(page).click(), () => page.keyboard.press('Escape')]) {
    await leave()
    await expect(page.getByTestId('discard')).toContainText('버릴까요')
    await expect(page.getByTestId('discard-keep')).toBeFocused()
    await page.getByTestId('discard-keep').click()
    await expect(page.getByTestId('contribution-usd')).toHaveValue('12')
  }
  // Escape again while asking answers nothing: only the two buttons do.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('discard')).toBeVisible()
  await page.getByTestId('discard-keep').click()
  await expect(page.getByTestId('contribution-usd')).toHaveValue('12')
  await back(page).click()
  await page.getByTestId('discard-confirm').click()
  await expect.poll(() => focused(page)).toBe('phone-menu-contribution')
  await row(page, 'phone-menu-contribution').click()
  await expect(page.getByTestId('contribution-usd')).toHaveValue('')
  // Nothing typed, or an answer on the screen: nothing to ask.
  await page.getByTestId('contribution-usd').fill('12')
  await page.getByTestId('contribution-submit').click()
  await expect(page.getByTestId('contribution-result')).toBeVisible()
  await closeButton(page).click()
  await expect(menu(page)).toBeHidden()
})

test('a changed target asks before it is thrown away, an unchanged one does not', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  await expect(page.getByTestId('target-symbol').first()).toHaveValue(/./)
  await back(page).click()
  await expect(page.getByTestId('discard')).toHaveCount(0)
  await page.getByTestId('target-open').click()
  await page.getByTestId('target-weight').first().fill('55')
  await closeButton(page).click()
  await expect(page.getByTestId('discard')).toBeVisible()
  await page.getByTestId('discard-keep').click()
  await expect(page.getByTestId('target-weight').first()).toHaveValue('55')
  await back(page).click()
  await page.getByTestId('discard-confirm').click()
  await expect.poll(() => focused(page)).toBe('target-open')
  expect(callsTo(gw, 'POST', '/api/v1/target')).toHaveLength(0)
})

test('a new answer of the target outweighs an older status that still says a change waits (#168)', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  gw.target = { ...gw.target, pending: null }
  await row(page, 'phone-menu-target').click()
  await expect(page.getByTestId('target-summary')).toHaveCount(1)
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
})

test('the halted card says the reason in words, without the code', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await open(page, gw)
  await openMenu(page)
  await expect(page.getByTestId('menu-halted')).toContainText('폰이나 Mac에서 정지함')
  await expect(page.getByTestId('menu-halted')).not.toContainText('OWNER_HALT')
})

/** Holds the answers of one call until all are let go; from then on the call answers as usual. */
async function hold(page: Page, pattern: string, method: string) {
  const waiting: (() => void)[] = []
  let held = true
  await page.route(pattern, async (route) => {
    if (route.request().method() !== method) return route.fallback()
    if (held) await new Promise<void>((resolve) => waiting.push(resolve))
    await route.fallback()
  })
  const all = (): void => {
    held = false
    waiting.forEach((release) => release())
  }
  return { count: () => waiting.length, all }
}

test('while a halt is being sent the question takes no second press, and the sheet can be left', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const halts = await hold(page, '**/api/v1/halt', 'POST')
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect.poll(halts.count).toBe(1)
  await expect(page.getByTestId('halt-confirm')).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('halt-confirm').click({ force: true })
  await page.getByTestId('halt-confirm').click({ force: true })
  expect(halts.count()).toBe(1)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
  halts.all()
  await openMenu(page)
  await expect(page.getByTestId('menu-halted')).toBeVisible()
})

test('a status that answers after the settings were opened changes neither the screen nor the focus', async ({ page }) => {
  const gw = freshGateway()
  await useGateway(page, gw)
  const reads = await hold(page, '**/api/v1/status', 'GET')
  await page.goto('/#/market')
  await openMenu(page)
  await expect(menu(page)).toContainText('상태를 읽는 중')
  await row(page, 'phone-menu-settings').click()
  const theme = menu(page).getByRole('radio', { name: '다크' })
  await theme.check()
  await theme.focus()
  await expect.poll(reads.count).toBeGreaterThan(0)
  reads.all()
  await page.waitForTimeout(300)
  await expect(title(page)).toHaveText('설정')
  await expect(theme).toBeFocused()
  await expect(theme).toBeChecked()
  await back(page).click()
  await expect(row(page, 'phone-menu-halt')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('phone-menu-settings')
})

test('the focus on a row of the unread menu stays on that row when the status arrives', async ({ page }) => {
  const gw = freshGateway()
  await useGateway(page, gw)
  const reads = await hold(page, '**/api/v1/status', 'GET')
  await page.goto('/#/market')
  await openMenu(page)
  await row(page, 'phone-menu-settings').focus()
  await expect.poll(reads.count).toBeGreaterThan(0)
  reads.all()
  await expect(row(page, 'phone-menu-halt')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('phone-menu-settings')
})

test('an accepted halt is still said on the home after the tab changes, until a status read answers', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-sheet')).toContainText('정지 요청은 받아들여졌습니다')
  await closeButton(page).click()
  await warning(page).click()
  await expect(page.getByTestId('gateway-error')).toBeVisible()
  await expect(page.getByTestId('halt-accepted')).toContainText('정지 요청은 받아들여졌습니다')
  gw.force.clear()
  await page.getByTestId('retry').click()
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
})

test('a status read sent before an accepted halt never replaces it', async ({ page }) => {
  const gw = freshGateway()
  await useGateway(page, gw)
  await page.goto('/#/market')
  const halts = await hold(page, '**/api/v1/halt', 'POST')
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect.poll(halts.count).toBe(1)
  // Home by the address while the halt runs; its first read is held with the answer from before the halt.
  const before = structuredClone(gw.status)
  let releaseOld = () => {}
  const old = new Promise<void>((resolve) => (releaseOld = resolve))
  let reads = 0
  await page.route('**/api/v1/status', async (route) => {
    reads += 1
    if (reads > 1) return route.fallback()
    await old
    await route.fulfill({ json: before })
  })
  await page.evaluate(() => void (window.location.hash = '#/rebalance'))
  await page.evaluate(() => void (window.location.hash = '#/'))
  await expect.poll(() => reads).toBeGreaterThan(0)
  halts.all()
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  releaseOld()
  await page.waitForTimeout(300)
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
})

test('a halt that fails after the screen was left is said where the owner is', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw, '#/market')
  const halts = await hold(page, '**/api/v1/halt', 'POST')
  gw.force.set('POST /api/v1/halt', { status: 500 })
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect.poll(halts.count).toBe(1)
  await page.evaluate(() => void (window.location.hash = '#/'))
  await expect(menu(page)).toBeHidden()
  halts.all()
  await expect(page.getByTestId('halt-failed')).toContainText('주문 정지 요청이 실패했습니다')
  await page.getByTestId('halt-failed').getByRole('button', { name: '확인' }).click()
  await expect(page.getByTestId('halt-failed')).toHaveCount(0)
})

// What a second press in the same place hits after a change of screen is never halt, log out or delete.
const DANGEROUS = '[data-testid="phone-menu-halt"], [data-testid="phone-menu-logout"], [data-testid="halt-confirm"], [data-testid="target-cancel-confirm"], [aria-label$=" 빼기"]'

async function pressTwiceSafe(page: Page, press: Locator, then: Locator, label: string) {
  await press.scrollIntoViewIfNeeded()
  const box = (await press.boundingBox())!
  // The whole width of what was pressed: a finger does not land on the same pixel.
  const points = [0.05, 0.5, 0.95].map((at) => ({ x: box.x + box.width * at, y: box.y + box.height / 2 }))
  await press.click()
  await expect(then).toBeVisible()
  await page.waitForTimeout(400)
  const hit = await page.evaluate(([list, selector]) => (list as { x: number; y: number }[]).map(({ x, y }) => document.elementFromPoint(x, y)?.closest(selector as string)?.outerHTML.slice(0, 80) ?? null), [points, DANGEROUS] as const)
  expect(hit, label).toEqual([null, null, null])
}

for (const [width, scale] of [[390, 100], [320, 100], [390, 200]] as const) {
  test(`a second press in the same place is never a dangerous button, at ${width} and ${scale}% text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    await open(page, gw)
    await page.addStyleTag({ content: `:root { font-size: ${scale}% }` })
    await openMenu(page)
    for (const [id, screen] of SCREENS) {
      await pressTwiceSafe(page, row(page, `phone-menu-${id}`), page.getByTestId(screen), `list to ${id}`)
      await pressTwiceSafe(page, back(page), page.getByTestId('menu-list'), `${id} back`)
    }
    await row(page, 'phone-menu-target').click()
    await pressTwiceSafe(page, page.getByTestId('target-cancel'), page.getByTestId('target-keep'), 'cancel asked')
    await pressTwiceSafe(page, page.getByTestId('target-keep'), page.getByTestId('target-cancel'), 'kept')
    await pressTwiceSafe(page, page.getByTestId('target-open'), page.getByTestId('target-symbol').first(), 'to change')
    await pressTwiceSafe(page, back(page), page.getByTestId('target-open'), 'change back')
    await page.getByTestId('target-cancel').click()
    await pressTwiceSafe(page, page.getByTestId('target-cancel-confirm'), page.getByTestId('target-open'), 'cancelled')
    await back(page).click()
    await row(page, 'phone-menu-halt').click()
    await pressTwiceSafe(page, page.getByTestId('halt-confirm'), page.getByTestId('menu-halted'), 'halted')
  })
}
