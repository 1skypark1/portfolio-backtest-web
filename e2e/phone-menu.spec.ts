// 내 메뉴 on a phone (#159): the log, the target, the extra funds, the notification, the settings, the ledger, halting and
// signing out. Fake gateway (synthetic examples) only.

import type { Page, Route } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test } from './fixtures'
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

test('each sheet on the menu gives the focus back to its row', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  for (const [id, sheet] of [['target', 'target-sheet'], ['contribution', 'contribution-sheet'], ['halt', 'halt-sheet'], ['settings', 'settings'], ['ledger', 'ledger-sheet']] as const) {
    await row(page, `phone-menu-${id}`).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(sheet)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId(sheet)).toBeHidden()
    expect(await focused(page), id).toBe(`phone-menu-${id}`)
    await expect(menu(page)).toBeVisible()
  }
})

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
  await sheet.getByRole('button', { name: '닫기', exact: true }).click()
  expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(0)
  expect(await focused(page)).toBe('phone-menu-halt')
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(sheet).toBeHidden()
  const halted = page.getByTestId('menu-halted')
  await expect(halted).toContainText('정지한 쪽: 폰')
  await expect(halted).toContainText('OWNER_HALT')
  await expect.poll(() => focused(page)).toBe('menu-halted')
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
  expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(1)
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the halted card of the menu is inverted ink and readable, in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    const gw = freshGateway()
    setHalted(gw)
    await open(page, gw)
    await openMenu(page)
    const card = page.getByTestId('menu-halted')
    await expect(card).toContainText('주문 정지됨')
    expect(await card.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(colorScheme === 'light' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)')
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
  await expect(page.getByTestId('halt-sheet').getByTestId('action-error')).toBeVisible()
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

test('the target window opens from the sheet and closes back to its button, and names where to cancel', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  const dialog = page.getByTestId('target-dialog')
  await dialog.getByRole('button', { name: '목표 변경 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('내 메뉴 › 목표 비중에서 취소')
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(await focused(page)).toBe('target-open')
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
    for (const [id, sheet] of [['target', 'target-sheet'], ['contribution', 'contribution-sheet'], ['halt', 'halt-sheet'], ['ledger', 'ledger-sheet']] as const) {
      await row(page, `phone-menu-${id}`).click()
      await expect(page.getByTestId(sheet)).toBeVisible()
      expect(await overflowOffenders(page), id).toEqual([])
      expect(await small(), id).toEqual([])
      await page.keyboard.press('Escape')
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

for (const [name, answer, says] of [
  ['is refused as malformed', (route: Route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_pending"}' }), 'invalid_pending'],
  ['loses its connection', (route: Route) => route.abort('internetdisconnected'), '게이트웨이에 연결하지 못했습니다'],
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

test('a halt that was accepted while the status cannot be read closes the menu and says so', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-accepted')).toContainText('정지 요청은 받아들여졌습니다')
  await expect(menu(page)).toBeHidden()
  await expect(page.getByTestId('halt-sheet')).toHaveCount(0)
  await expect(page.getByTestId('gateway-error')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('retry')
  gw.force.clear()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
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
    await expect(page.getByTestId('halt-accepted')).toBeVisible()
    expect(await overflowOffenders(page), 'accepted halt').toEqual([])
    expect(await retrySize(), 'accepted halt').toEqual([true, true])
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

for (const [id, sheet] of [
  ['target', 'target-sheet'],
  ['contribution', 'contribution-sheet'],
  ['halt', 'halt-sheet'],
  ['settings', 'settings'],
] as const) {
  test(`a tapped notification leaves the ${id} sheet on the menu alone`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw)
    await openMenu(page)
    await row(page, `phone-menu-${id}`).click()
    await expect(page.getByTestId(sheet)).toBeVisible()
    const before = callsTo(gw, 'GET', '/api/v1/account').length
    await tapped(page)
    await expect.poll(() => callsTo(gw, 'GET', '/api/v1/account').length).toBeGreaterThan(before)
    await expect(page.getByTestId(sheet)).toBeVisible()
    await expect(menu(page)).toBeVisible()
  })
}

test('a cancel that was accepted while the status cannot be read says so', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.waitForTimeout(100)
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('target-cancel-confirm').click()
  await expect(page.getByTestId('cancel-accepted')).toContainText('목표 변경 취소 요청은 받아들여졌습니다')
  await expect(menu(page)).toBeHidden()
  await expect(page.getByTestId('target-sheet')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('retry')
  expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(1)
  gw.force.clear()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('home-total')).toBeVisible()
  await expect(page.getByTestId('cancel-accepted')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
})

for (const width of [320, 390, 402]) {
  test(`what a reread and a failed one on the log add does not overflow sideways at ${width}`, async ({ page }) => {
    // Before the example plan's cutoff, so that its sheet is one that could still be placed.
    await page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z'))
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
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

test('a sheet on the menu opened right after another closed is not closed by that one reporting late', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await expect(page.getByTestId('halt-sheet')).toBeVisible()
  // The dialog reports its close in a later task; the next row is pressed before that, as a quick second tap would.
  const closedFirst = await page.evaluate(async () => {
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="halt-sheet"]')!
    dialog.querySelector<HTMLElement>('.settings__close')!.click()
    for (let i = 0; i < 50 && dialog.open; i += 1) await Promise.resolve()
    const closed = !dialog.open
    document.querySelector<HTMLElement>('[data-testid="phone-menu-contribution"] button')!.click()
    return closed
  })
  expect(closedFirst, 'the first sheet had closed before the second tap').toBe(true)
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)))
  await expect(page.getByTestId('contribution-sheet')).toBeVisible()
})
