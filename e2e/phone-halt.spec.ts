// The halt on the phone when answers hang, fail, arrive late or out of order (#188), and the menu's other requests that
// cannot be taken back. Whatever happens, the owner can see what is known, leave the sheet and send the halt again. Fake
// gateway (synthetic examples) only; the order of the answers is the test's.

import type { Page, Route } from '@playwright/test'
import { addVirtualAuthenticator, callsTo, freshGateway, openGateway as open, withSell, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { held } from './fixtures/account/held'
import { expect, test, comeBack } from './fixtures'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const SENDING = '정지를 보내는 중입니다. 아직 답이 없습니다'
const READING = '정지 요청은 받아들여졌습니다. 상태를 읽는 중입니다'
const REFUSED = '정지하지 못했습니다. 로그인이 끝났습니다. 다시 로그인한 뒤 정지하세요'
const FROM = [
  ['the home', ''],
  ['another tab', '#/market'],
] as const

const menu = (page: Page) => page.getByTestId('phone-menu')
const row = (page: Page, id: string) => page.getByTestId(id).getByRole('button')
const back = (page: Page) => menu(page).getByRole('button', { name: '뒤로', exact: true })
const closeButton = (page: Page) => menu(page).getByRole('button', { name: '닫기', exact: true })
const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-testid]:not(dialog):not([data-testid="app"])')?.getAttribute('data-testid') ?? document.activeElement?.tagName)
const outline = (page: Page) => page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)
const tab = (page: Page, id: string) => page.getByTestId(`tab-${id}`).click()

async function openMenu(page: Page): Promise<void> {
  await page.getByTestId('phone-menu-open').click()
  await expect(menu(page)).toBeVisible()
}

async function pressHalt(page: Page): Promise<void> {
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
}

const heldHalts = (page: Page) => held(page, '**/api/v1/halt', 'POST')
const heldReads = (page: Page) => held(page, '**/api/v1/status', 'GET')

for (const [from, hash] of FROM) {
  test(`from ${from}: a halt that never answers keeps no sheet shut, is said on every tab and can be sent again`, async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await open(page, gw, hash)
    const halts = await heldHalts(page)
    await pressHalt(page)
    await expect.poll(halts.count).toBe(1)
    await expect(page.getByTestId('halt-sheet')).toContainText(SENDING)
    await expect(page.getByTestId('halt-confirm')).toHaveAttribute('aria-disabled', 'true')
    await back(page).click()
    await expect(page.getByTestId('menu-list')).toBeVisible()
    await expect(menu(page).getByTestId('halt-sending')).toContainText(SENDING)
    await closeButton(page).click()
    await expect(menu(page)).toBeHidden()
    for (const id of ['market', 'lab', 'forecast', 'home']) {
      await tab(page, id)
      await expect(page.getByTestId('halt-sending'), id).toContainText(SENDING)
      await expect(page.getByTestId('halt-sending'), id).toBeInViewport()
    }
    await expect(page.getByTestId('halt-resend')).toHaveCount(0)
    await page.clock.fastForward(8_000)
    await page.getByTestId('halt-resend').click()
    await expect.poll(halts.count).toBe(2)
    await expect(page.getByTestId('halt-sending')).toContainText(SENDING)
    // The second is taken; the first is lost after that and covers nothing.
    await halts.take(1)
    await expect(page.getByTestId('halt-sending')).toHaveCount(0)
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await halts.lose(0)
    await page.waitForTimeout(200)
    await expect(page.getByTestId('halt-failed')).toHaveCount(0)
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  })

  test(`from ${from}: a success that arrives after the newer request failed counts`, async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await open(page, gw, hash)
    const halts = await heldHalts(page)
    await pressHalt(page)
    await page.clock.fastForward(8_000)
    await expect(page.getByTestId('halt-confirm')).toHaveText('다시 보내기')
    await page.getByTestId('halt-confirm').click()
    await expect.poll(halts.count).toBe(2)
    await halts.fail(1)
    await expect(menu(page).getByTestId('halt-failed')).toContainText('주문 정지 요청이 실패했습니다')
    await halts.take(0)
    await expect(page.getByTestId('menu-halted')).toBeVisible()
    await expect(page.getByTestId('halt-failed')).toHaveCount(0)
  })

  test(`from ${from}: a halt refused because the session ended says so on every tab and through the log-in screen`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw, hash)
    await openMenu(page)
    await row(page, 'phone-menu-halt').click()
    gw.session = false
    const reads = callsTo(gw, 'GET', '/api/v1/status').length
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('halt-failed')).toContainText(REFUSED)
    await expect(page.getByTestId('menu-ledger')).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(callsTo(gw, 'GET', '/api/v1/status'), 'no read after the 401').toHaveLength(reads)
    if (!hash) await expect(page.getByTestId('login')).toContainText('로그인이 끝났습니다')
    for (const id of ['market', 'lab', 'forecast', 'home']) {
      await tab(page, id)
      await expect(page.getByTestId('halt-failed'), id).toContainText(REFUSED)
      await expect(page.getByTestId('halt-failed'), id).toBeInViewport()
    }
    await expect(page.getByTestId('login')).toBeVisible()
    // Without a session there is nothing to send it through.
    await expect(page.getByTestId('halt-resend')).toHaveCount(0)
  })

  test(`from ${from}: an accepted halt is said by the list, the halt screen and the home until the status is read`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw, hash)
    await openMenu(page)
    await row(page, 'phone-menu-halt').click()
    const reads = await heldReads(page)
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('halt-sheet')).toContainText(READING)
    await expect(page.getByTestId('halt-confirm')).toHaveCount(0)
    await back(page).click()
    await expect(page.getByTestId('menu-list')).toContainText(READING)
    await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
    await closeButton(page).click()
    if (hash) {
      await expect(page.getByTestId('halt-accepted')).toContainText(READING)
    } else {
      const card = page.getByTestId('home-status')
      await expect(card).toContainText(READING)
      await expect(card).not.toContainText('할 일 없음')
      await expect(card).not.toContainText('토스')
      await expect(card.getByTestId('leg-row')).toHaveCount(0)
      await expect(page.getByTestId('plan-open')).toHaveCount(0)
    }
    await reads.open()
    if (hash) await tab(page, 'home')
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await expect(page.getByText(READING)).toHaveCount(0)
  })

  test(`from ${from}: a late answer closes no screen and drops nothing typed, also when the status cannot be read`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw, hash)
    const halts = await heldHalts(page)
    await pressHalt(page)
    await back(page).click()
    await row(page, 'phone-menu-contribution').click()
    await page.getByTestId('contribution-usd').fill('12')
    gw.force.set('GET /api/v1/status', { status: 500 })
    await halts.take(0)
    await expect(menu(page).getByTestId('halt-accepted')).toContainText('상태를 다시 읽지 못했습니다')
    await expect(page.getByTestId('contribution-sheet')).toBeVisible()
    await expect(page.getByTestId('contribution-usd')).toHaveValue('12')
  })
}

test('an accepted halt whose status cannot be read leaves the halt screen with a way to read again', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  const sheet = page.getByTestId('halt-sheet')
  await expect(sheet).toContainText('정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다')
  await expect(menu(page).getByRole('heading', { name: '주문 정지' })).toBeFocused()
  await expect(page.getByTestId('halt-confirm')).toHaveCount(0)
  gw.force.clear()
  await sheet.getByTestId('accepted-retry').click()
  await expect(page.getByTestId('menu-halted')).toBeVisible()
  await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
})

test('a failed halt is said over an open sheet and from 768, and goes once the status says halted', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const halts = await heldHalts(page)
  await pressHalt(page)
  await back(page).click()
  await row(page, 'phone-menu-ledger').click()
  await halts.fail(0)
  const failed = menu(page).getByTestId('halt-failed')
  await expect(failed).toContainText('주문 정지 요청이 실패했습니다')
  await expect(failed).toBeInViewport()
  await closeButton(page).click()
  await page.setViewportSize({ width: 1180, height: 820 })
  await expect(page.getByTestId('halt-failed')).toBeInViewport()
  setHalted(gw, { haltedBy: 'owner-mac' })
  await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByTestId('halt-failed')).toHaveCount(0)
})

test('putting a failed halt away keeps the focus on the screen', async ({ page }) => {
  const gw = freshGateway()
  gw.force.set('POST /api/v1/halt', { status: 500 })
  await open(page, gw, '#/market')
  await pressHalt(page)
  await menu(page).getByTestId('halt-failed').getByRole('button', { name: '확인' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('halt-failed')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-testid="phone-menu"]') !== null && document.activeElement !== document.body)).toBe(true)
  await closeButton(page).click()
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await closeButton(page).click()
  await page.getByTestId('halt-failed').getByRole('button', { name: '확인' }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
})

test('while log out is not answered no other row opens, then the sheet can be left, and its failure is said where the owner is', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw, '#/market')
  const outs = await held(page, '**/api/v1/auth/logout', 'POST')
  await openMenu(page)
  await row(page, 'phone-menu-logout').click()
  await expect.poll(outs.count).toBe(1)
  for (const id of ['log', 'target', 'contribution', 'settings', 'ledger', 'halt', 'logout']) {
    await row(page, `phone-menu-${id}`).click()
    await expect(page.getByTestId('menu-list'), id).toBeVisible()
  }
  expect(outs.count()).toBe(1)
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'true')
  await closeButton(page).click({ force: true })
  await expect(menu(page)).toBeVisible()
  await page.clock.fastForward(8_000)
  await expect(menu(page).getByTestId('ask-slow')).toContainText('로그아웃 요청에 아직 답이 없습니다. 요청은 나중에 도착할 수 있습니다')
  await row(page, 'phone-menu-contribution').click()
  await expect(page.getByTestId('contribution-sheet')).toBeVisible()
  await outs.fail(0)
  await expect(menu(page).getByTestId('signout-failed')).toContainText('로그아웃하지 못했습니다')
  await expect(page.getByTestId('contribution-sheet')).toBeVisible()
  await closeButton(page).click()
  await expect(page.getByTestId('signout-failed')).toBeInViewport()
  await expect(page.getByTestId('ask-slow')).toHaveCount(0)
})

test('an accepted proposal is still said when the status cannot be read back', async ({ page }) => {
  const gw = freshGateway()
  gw.session = false
  await addVirtualAuthenticator(page)
  await open(page, gw)
  await page.getByTestId('enroll-code').fill('a1b2c3d4')
  await page.getByTestId('enroll-button').click()
  await page.getByTestId('login-button').click()
  await expect(page.getByTestId('home')).toBeVisible()
  await fillProposal(page)
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('target-submit').click()
  await expect(page.getByTestId('target-done')).toContainText('제안했습니다')
  await page.waitForTimeout(300)
  await expect(page.getByTestId('target-done')).toBeVisible()
  await expect(page.getByTestId('target-weight').first()).toHaveValue('50')
})

async function sendHeldCancel(page: Page) {
  const cancels = await held(page, '**/api/v1/target/pending?*', 'DELETE')
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(1)
  return cancels
}

test('while a cancel is not answered it cannot be kept, then the sheet can be left with the request said', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  await expect(page.getByTestId('target-keep')).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('target-keep').click({ force: true })
  await expect(page.getByTestId('target-cancel-confirm')).toBeVisible()
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'true')
  await page.clock.fastForward(8_000)
  await expect(menu(page).getByTestId('ask-slow')).toContainText('변경 취소 요청에 아직 답이 없습니다. 요청은 나중에 도착할 수 있습니다')
  await closeButton(page).click()
  await expect(menu(page)).toBeHidden()
  await expect(page.getByTestId('ask-slow')).toBeInViewport()
  await cancels.take(0)
  await expect(page.getByTestId('ask-slow')).toHaveCount(0)
  await expect(page.getByTestId('home-target-pending')).toHaveCount(0)
})

test('a cancel that is slow can be sent again, and what the first says late is nothing', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  await page.clock.fastForward(8_000)
  await closeButton(page).click()
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await expect(page.getByTestId('target-keep')).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(2)
  await cancels.take(1)
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await expect(page.getByTestId('ask-slow')).toHaveCount(0)
  await cancels.fail(0)
  await page.waitForTimeout(300)
  await expect(page.getByTestId('action-error')).toHaveCount(0)
})

test('a question asked again about a cancel on its way closes once the first answer says it was taken (#234)', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  await page.clock.fastForward(8_000)
  await closeButton(page).click()
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await expect.poll(() => focused(page)).toBe('target-keep')
  await cancels.take(0)
  await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('target-open')
})

/** The example change replaced by another, as the gateway then has it. */
function replace(gw: FakeGateway, targetHashPrefix: string): void {
  const pending = { ...freshGateway().target.pending!, targetHashPrefix, assets: [{ symbol: 'NEW', weightBp: 10000 }] }
  gw.target = { ...gw.target, pending }
  gw.status = { ...gw.status, targetPending: { effectiveAt: pending.effectiveAt } }
}

test('a cancel with no answer about an earlier change does not hold the question about a later one (#234)', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  await page.clock.fastForward(8_000)
  await closeButton(page).click()
  replace(gw, 'feedfeed')
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await expect(page.getByTestId('target-pending')).toContainText('NEW')
  await page.getByTestId('target-cancel').click()
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(2)
  await cancels.take(1)
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await closeButton(page).click()
  replace(gw, 'cafecafe')
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await expect(page.getByTestId('target-keep')).toHaveAttribute('aria-disabled', 'false')
  await page.getByTestId('target-keep').click()
  await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
})

test('an earlier cancel answered late does not take the focus off the close button (#234)', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  await page.clock.fastForward(8_000)
  await closeButton(page).click()
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await expect.poll(() => focused(page)).toBe('target-keep')
  await closeButton(page).focus()
  await cancels.take(0)
  await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
  await page.waitForTimeout(300)
  await expect(closeButton(page)).toBeFocused()
})

test('a cancel taken after a read already took the card away puts the focus on the change button (#234)', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  gw.target = { ...gw.target, pending: null }
  gw.status = { ...gw.status, targetPending: null }
  await comeBack(page)
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  // Another return draws the menu again, and the sheet gives the lost focus to its title.
  const reads = callsTo(gw, 'GET', '/api/v1/status').length
  await comeBack(page)
  await expect.poll(() => callsTo(gw, 'GET', '/api/v1/status').length).toBeGreaterThan(reads)
  await expect(menu(page).locator('.settings__title')).toBeFocused()
  await cancels.accept(0)
  await expect.poll(() => focused(page)).toBe('target-open')
})

test('a change that another replaced is said once the newer request is slow too (#234)', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  await page.clock.fastForward(8_000)
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(2)
  replace(gw, 'feedfeed')
  // Refused: the older one's words are not said while the newer one is on its way.
  await cancels.take(0)
  await expect(page.getByTestId('target-pending')).toContainText('NEW')
  await page.clock.fastForward(8_000)
  await expect(page.getByTestId('target-sheet').getByTestId('action-error')).toContainText('대기 중인 변경이 바뀌었습니다')
  await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
})

test('a cancel refused for want of a session says so over the log-in screen (#234)', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await sendHeldCancel(page)
  gw.session = false
  await cancels.refuse(0)
  await expect(page.getByTestId('login')).toBeVisible()
  await expect(page.getByTestId('said-cancel')).toContainText('목표 변경을 취소하지 못했습니다. 로그인이 끝났습니다')
})

test('a cancel taken after its sheet was left is said in one line when the status cannot be read (#234)', async ({ page }) => {
  const gw = freshGateway()
  const cancels = await leaveASentCancel(page, gw, '')
  gw.force.set('GET /api/v1/status', { status: 500 })
  const reads = callsTo(gw, 'GET', '/api/v1/status').length
  await cancels.take(0)
  await expect(page.getByTestId('said-cancel')).toContainText('목표 변경을 취소했습니다')
  await expect.poll(() => callsTo(gw, 'GET', '/api/v1/status').length).toBeGreaterThan(reads)
  await expect(page.getByTestId('home-target-pending')).toHaveCount(0)
  await page.waitForTimeout(300)
  await expect(page.getByTestId('cancel-accepted')).toHaveCount(0)
})

test('a cancelled change does not stay waiting when neither the status nor the target can be read again', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.waitForTimeout(100)
  gw.force.set('GET /api/v1/status', { status: 500 })
  const targets = await held(page, '**/api/v1/target', 'GET')
  await page.getByTestId('target-cancel-confirm').click()
  await expect(menu(page).getByTestId('cancel-accepted')).toContainText('목표 변경 취소 요청은 받아들여졌습니다')
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('target-open')
  await expect.poll(targets.count).toBeGreaterThan(0)
  await targets.fail(0)
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await closeButton(page).click()
  await expect(page.getByTestId('home-status')).toBeVisible()
  await expect(page.getByTestId('home-target-pending')).toHaveCount(0)
})

test('the halted card of the list says when it is the last value read, and names no code it has words for', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw, { haltCodes: ['OWNER_HALT', 'NEW_CODE'] })
  await open(page, gw, '#/market')
  await openMenu(page)
  const card = page.getByTestId('menu-halted')
  await expect(card).toContainText('폰이나 Mac에서 정지함')
  await expect(card).not.toContainText('OWNER_HALT')
  await expect(card).toContainText('NEW_CODE')
  await expect(card).not.toContainText('마지막으로 읽은 값')
  await closeButton(page).click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await openMenu(page)
  await expect(card).toContainText('마지막으로 읽은 값')
})

for (const hash of ['', '#/market']) {
  test(`opening the log by touch from ${hash || 'the home'} puts the focus on its title with no ring`, async ({ page }) => {
    await open(page, freshGateway(), hash)
    await page.getByTestId('phone-menu-open').tap()
    await row(page, 'phone-menu-log').tap()
    await expect(page.getByTestId('log')).toBeVisible()
    const title = page.getByTestId('phone-head').getByRole('heading', { name: '기록' })
    await expect(title).toBeFocused()
    expect(await outline(page)).toBe('none')
    await page.getByTestId('log-back').tap()
    await expect.poll(() => focused(page)).toBe('phone-menu-open')
    expect(await outline(page)).toBe('none')
  })
}

test('a sheet closed by touch leaves no ring on the button it gives the focus back to, and a key brings it', async ({ page }) => {
  await open(page, freshGateway(), '#/market')
  await page.getByTestId('phone-menu-open').tap()
  await closeButton(page).tap()
  await expect(page.getByTestId('phone-menu-open')).toBeFocused()
  expect(await outline(page)).toBe('none')
  await page.getByTestId('phone-menu-open').tap()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('phone-menu-open')).toBeFocused()
  expect(await outline(page)).not.toBe('none')
})

test('the question about unsaved input rings 계속 입력 for the keyboard only', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await row(page, 'phone-menu-contribution').click()
  await page.getByTestId('contribution-usd').fill('12')
  await closeButton(page).tap()
  await expect(page.getByTestId('discard-keep')).toBeFocused()
  expect(await outline(page)).toBe('none')
  await page.getByTestId('discard-keep').tap()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('discard-keep')).toBeFocused()
  expect(await outline(page)).not.toBe('none')
})

test('the log has the frame’s head, the warning line under it and the events first', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.funded = false
  await open(page, gw, '#/log')
  await expect(page.getByTestId('log')).toBeVisible()
  await expect(page.getByTestId('phone-head')).toContainText('기록')
  await expect(page.getByRole('heading', { name: '기록' })).toHaveCount(1)
  const line = (await page.getByTestId('phone-warning').boundingBox())!
  const button = (await page.getByTestId('phone-menu-open').boundingBox())!
  expect(line.y).toBeGreaterThanOrEqual(button.y + button.height)
  const tops = await Promise.all(['log-entries', 'fills-summary', 'ledger-state'].map(async (id) => (await page.getByTestId(id).boundingBox())!.y))
  expect(tops).toEqual([...tops].sort((a, b) => a - b))
  await expect(page.getByTestId('log-kind').locator('..')).toHaveClass(/pfield/)
})

for (const [width, scale] of [[390, 100], [320, 100], [390, 200], [430, 100]] as const) {
  test(`그대로 두기 stands where 변경 취소… was, with the red one under it, at ${width} and ${scale}%`, async ({ page }) => {
    await page.setViewportSize({ width, height: scale === 100 && width === 430 ? 1400 : 844 })
    await open(page, freshGateway())
    await page.addStyleTag({ content: `:root { font-size: ${scale}% }` })
    await openMenu(page)
    await row(page, 'phone-menu-target').click()
    const cancel = page.getByTestId('target-cancel')
    // No room is kept for a button that is not there.
    const above = await cancel.evaluate((el) => el.getBoundingClientRect().top - el.previousElementSibling!.getBoundingClientRect().bottom)
    expect(above).toBeLessThan(20)
    await cancel.scrollIntoViewIfNeeded()
    const was = (await cancel.boundingBox())!
    await cancel.click()
    const keep = page.getByTestId('target-keep')
    await expect(keep).toBeFocused()
    await page.waitForTimeout(300)
    const is = (await keep.boundingBox())!
    expect([is.x, is.y, is.width, is.height].map(Math.round)).toEqual([was.x, was.y, was.width, was.height].map(Math.round))
    expect((await page.getByTestId('target-cancel-confirm').boundingBox())!.y).toBeGreaterThan(is.y + is.height - 1)
  })
}

test('the outlined boxes are the kit’s card, the range is a row that opens, and × is a 44px button', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  await expect(page.getByTestId('target-replaces')).toHaveClass(/pcard/)
  const remove = page.getByRole('button', { name: /빼기$/ }).first()
  const box = (await remove.boundingBox())!
  expect([box.width, box.height].map(Math.round)).toEqual([44, 44])
  const summary = page.getByTestId('target-dialog').locator('summary').first()
  await expect(summary).toContainText('허용 범위')
  // Nothing hangs under the row in its card.
  const under = await summary.evaluate((el) => el.closest('.acct-target-row')!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)
  expect(under).toBeLessThan(8)
  await summary.click()
  await expect(page.getByTestId('target-lower').first()).toBeVisible()
  await page.getByTestId('target-dialog').getByRole('button', { name: '목표 변경 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('내 메뉴 › 목표 비중에서 취소')
})

// The guard of useSheetDialog: a close that arrives late belongs to the closing before, not to the sheet that is open now.
test('a sheet closed and opened again before the close is reported stays open', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  const reopened = await page.evaluate(async () => {
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="phone-menu"]')!
    let reported = false
    dialog.addEventListener('close', () => (reported = true))
    dialog.querySelector<HTMLElement>('.settings__close')!.click()
    for (let i = 0; i < 50 && dialog.open; i += 1) await Promise.resolve()
    document.querySelector<HTMLElement>('[data-testid="phone-menu-open"]')!.click()
    for (let i = 0; i < 50 && !dialog.open; i += 1) await Promise.resolve()
    return { open: dialog.open, before: !reported }
  })
  expect(reopened).toEqual({ open: true, before: true })
  await page.waitForTimeout(200)
  await expect(menu(page)).toBeVisible()
})

test('from 768 the target window is built once: the focus is in it and the target is read once', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  const gw = freshGateway()
  await open(page, gw)
  await tab(page, 'home')
  await expect(page.getByTestId('target-open')).toBeVisible()
  // The home's own read, which can reach the fake after its button is drawn.
  await expect.poll(() => callsTo(gw, 'GET', '/api/v1/target').length).toBe(1)
  const reads = callsTo(gw, 'GET', '/api/v1/target').length
  await page.getByTestId('target-open').click()
  const dialog = page.getByTestId('target-dialog')
  await expect(dialog.getByTestId('target-symbol').first()).toBeVisible()
  expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="target-dialog"]') !== null && document.activeElement?.tagName !== 'DIALOG')).toBe(true)
  expect(callsTo(gw, 'GET', '/api/v1/target')).toHaveLength(reads + 1)
})

const OLD_LOGIN = '앞선 로그인에서 보낸 정지는 되지 않았습니다'
const UNTIL_LOGIN = '정지 요청은 받아들여졌습니다. 로그인하기 전에는 상태를 알 수 없습니다'


/** Opens signed out, enrols a passkey and logs in, so that the test can log in again later. */
async function signIn(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  gw.session = false
  await addVirtualAuthenticator(page)
  await open(page, gw, hash)
  await tab(page, 'home')
  await page.getByTestId('enroll-code').fill('a1b2c3d4')
  await page.getByTestId('enroll-button').click()
  await page.getByTestId('login-button').click()
  await expect(page.getByTestId('home')).toBeVisible()
  if (hash) await page.evaluate((to) => void (window.location.hash = to), hash)
}
async function endSession(page: Page, gw: FakeGateway): Promise<void> {
  gw.session = false
  await tab(page, 'home')
  await comeBack(page)
  await expect(page.getByTestId('login')).toBeVisible()
}
async function logInAgain(page: Page): Promise<void> {
  await page.getByTestId('login-button').click()
  await expect(page.getByTestId('home')).toBeVisible()
}

// -------------------------------------------------------------------------------------------- A: the phone turned wide

for (const [what, funded] of [
  ['a plan to place', true],
  ['nothing to do', null],
] as const) {
  for (const fails of [false, true]) {
    test(`a halt sent before the screen turned wide, with ${what}, is read there${fails ? ' and said when the read fails' : ''}`, async ({ page }) => {
      const gw = freshGateway()
      if (funded === null) gw.plan = { ...gw.plan, plan: null }
      else gw.plan.plan.funded = funded
      // Before the synthetic plan's cutoff, so that its words are the ones that say to place.
      await page.clock.install({ time: new Date('2000-01-03T16:00:00.000Z') })
      await open(page, gw)
      const halts = await heldHalts(page)
      await pressHalt(page)
      await page.setViewportSize({ width: 844, height: 390 })
      // The wide home's own card: the phone's is still up for a moment after the turn.
      const card = page.locator('.acct-state[data-testid="home-status"]')
      await expect(card).toContainText(funded === null ? '할 일 없음' : '토스 앱에서 직접 냅니다')
      const reads = await heldReads(page)
      await halts.take(0)
      await expect(card).toContainText('정지 요청은 받아들여졌습니다')
      await expect(card).toContainText('상태를 읽는 중입니다')
      await expect(card).not.toContainText('할 일 없음')
      await expect(card).not.toContainText('토스')
      await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
      if (fails) {
        await expect.poll(reads.count).toBeGreaterThan(0)
        for (let i = 0; i < reads.count(); i += 1) await reads.fail(i)
        await expect(card).toContainText('상태를 다시 읽지 못했습니다')
        await expect(card).not.toContainText('할 일 없음')
        await expect(card).not.toContainText('토스')
      } else {
        await reads.open()
        await expect(card).toContainText('주문 정지됨')
      }
    })
  }
}

// -------------------------------------------------------------------------------- B and C: across the end of a session

for (const [from, hash] of FROM) {
  test(`from ${from}: the refusal of an earlier login that arrives after a new one says so and can be sent again`, async ({ page }) => {
    const gw = freshGateway()
    await signIn(page, gw, hash)
    const halts = await heldHalts(page)
    await pressHalt(page)
    await back(page).click()
    await closeButton(page).click()
    await endSession(page, gw)
    await logInAgain(page)
    await halts.refuse(0)
    const failed = page.getByTestId('halt-failed')
    await expect(failed).toContainText(OLD_LOGIN)
    await expect(failed).not.toContainText('로그인이 끝났습니다')
    await page.getByTestId('halt-resend').click()
    await expect.poll(halts.count).toBe(2)
    await halts.take(1)
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await expect(failed).toHaveCount(0)
  })

  test(`from ${from}: a refusal still shown after logging in again says it was the earlier login's`, async ({ page }) => {
    const gw = freshGateway()
    await signIn(page, gw, hash)
    await openMenu(page)
    await row(page, 'phone-menu-halt').click()
    gw.session = false
    await page.getByTestId('halt-confirm').click()
    const failed = page.getByTestId('halt-failed')
    await expect(failed).toContainText(REFUSED)
    await expect(page.getByTestId('halt-resend')).toHaveCount(0)
    await tab(page, 'home')
    await logInAgain(page)
    await expect(failed).toContainText(OLD_LOGIN)
    await expect(failed).not.toContainText('로그인이 끝났습니다')
    await page.getByTestId('halt-resend').click()
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await expect(failed).toHaveCount(0)
  })

  test(`from ${from}: a halt accepted after the session ended says the state waits for a login`, async ({ page }) => {
    const gw = freshGateway()
    await signIn(page, gw, hash)
    const halts = await heldHalts(page)
    await pressHalt(page)
    await back(page).click()
    await closeButton(page).click()
    await endSession(page, gw)
    await halts.accept(0)
    setHalted(gw)
    const line = page.getByTestId('halt-accepted')
    for (const id of ['home', 'market']) {
      await tab(page, id)
      await expect(line, id).toContainText(UNTIL_LOGIN)
      await expect(line, id).not.toContainText('읽는 중')
    }
    await tab(page, 'home')
    await logInAgain(page)
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await expect(line).toHaveCount(0)
  })
}

// ------------------------------------------------------------------------------------- D: the halt row stays in the menu

test('the menu keeps the halt row when the halt and the read failed and the tab changed', async ({ page }) => {
  const gw = freshGateway()
  gw.force.set('POST /api/v1/halt', { status: 500 })
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-failed')).toBeVisible()
  await back(page).click()
  await closeButton(page).click()
  await tab(page, 'market')
  gw.force.delete('POST /api/v1/halt')
  await openMenu(page)
  await expect(page.getByTestId('menu-unread')).toBeVisible()
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  // The failed one and this one.
  await expect.poll(() => callsTo(gw, 'POST', '/api/v1/halt').length).toBe(2)
  await expect(page.getByTestId('halt-sheet')).toContainText('정지 요청은 받아들여졌습니다')
})

for (const [from, hash] of FROM) {
  test(`from ${from}: the menu keeps the halt row when no status was ever read`, async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await open(page, gw, hash)
    await openMenu(page)
    await expect(page.getByTestId('menu-unread')).toBeVisible()
    await expect(page.getByTestId('menu-unread')).not.toContainText('여기에서 정지할 수 없습니다')
    await row(page, 'phone-menu-halt').click()
    await page.getByTestId('halt-confirm').click()
    await expect.poll(() => callsTo(gw, 'POST', '/api/v1/halt').length).toBe(1)
    await expect(menu(page).getByText('정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다')).toBeVisible()
    await back(page).click()
    await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
    // With no row to go back to, the focus goes to the sheet's title.
    await expect(menu(page).getByRole('heading', { name: '내 메뉴' })).toBeFocused()
  })

  test(`from ${from}: the menu keeps the halt row when the last value says halted and the newest read failed`, async ({ page }) => {
    const gw = freshGateway()
    setHalted(gw)
    await open(page, gw, hash)
    await openMenu(page)
    await expect(page.getByTestId('menu-halted')).toBeVisible()
    await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
    await closeButton(page).click()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await openMenu(page)
    await expect(page.getByTestId('menu-halted')).toContainText('마지막으로 읽은 값')
    await row(page, 'phone-menu-halt').click()
    await expect(page.getByTestId('halt-sheet')).toContainText('주문을 정지할까요')
    await page.waitForTimeout(300)
    await page.getByTestId('halt-confirm').click()
    await expect.poll(() => callsTo(gw, 'POST', '/api/v1/halt').length).toBe(1)
  })
}

// ------------------------------------------------------------------- E: the outcome of a request whose sheet was left

async function leaveASentCancel(page: Page, gw: FakeGateway, hash: string) {
  await page.clock.install()
  await open(page, gw, hash)
  const cancels = await sendHeldCancel(page)
  await page.clock.fastForward(8_000)
  await closeButton(page).click()
  await expect(menu(page)).toBeHidden()
  return cancels
}

/** The line stays on every tab until it is put away, once. */
async function saidOnce(page: Page, id: string, text: string): Promise<void> {
  const line = page.getByTestId(id)
  await expect(line).toContainText(text)
  for (const name of ['market', 'lab', 'forecast', 'home']) {
    await tab(page, name)
    await expect(line, name).toContainText(text)
    await expect(line, name).toBeInViewport()
  }
  await line.getByRole('button', { name: '확인' }).click()
  await expect(line).toHaveCount(0)
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await expect(line).toHaveCount(0)
}

for (const [from, hash] of FROM) {
  test(`from ${from}: a cancel that fails after its sheet was left is said once`, async ({ page }) => {
    const cancels = await leaveASentCancel(page, freshGateway(), hash)
    await cancels.fail(0)
    await saidOnce(page, 'said-cancel', '목표 변경을 취소하지 못했습니다')
  })

  test(`from ${from}: a cancel that succeeds after its sheet was left is said once`, async ({ page }) => {
    const cancels = await leaveASentCancel(page, freshGateway(), hash)
    await cancels.take(0)
    await saidOnce(page, 'said-cancel', '목표 변경을 취소했습니다')
  })
}

test('a cancel refused after its sheet was left and the session ended is still said', async ({ page }) => {
  const gw = freshGateway()
  const cancels = await leaveASentCancel(page, gw, '')
  await endSession(page, gw)
  await cancels.refuse(0)
  await expect(page.getByTestId('said-cancel')).toContainText('목표 변경을 취소하지 못했습니다')
})

async function fillProposal(page: Page): Promise<void> {
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  await page.getByTestId('target-weight').first().fill('50')
  await page.getByTestId('target-weight').nth(1).fill('50')
}

for (const [ending, text] of [
  ['take', '제안했습니다'],
  ['fail', '목표를 제안하지 못했습니다'],
] as const) {
  test(`a proposal whose sheet was left is said once when it ${ending === 'take' ? 'succeeds' : 'fails'}`, async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await signIn(page, gw)
    const posts = await held(page, '**/api/v1/target', 'POST')
    await fillProposal(page)
    await page.getByTestId('target-submit').click()
    await expect.poll(posts.count).toBe(1)
    await page.clock.fastForward(8_000)
    await closeButton(page).click()
    await page.getByTestId('discard-confirm').click()
    await expect(menu(page)).toBeHidden()
    await posts[ending](0)
    await saidOnce(page, 'said-proposal', text)
  })

  test(`a proposal that ${ending === 'take' ? 'succeeds' : 'fails'} with its form on screen is said there alone`, async ({ page }) => {
    const gw = freshGateway()
    await signIn(page, gw)
    const posts = await held(page, '**/api/v1/target', 'POST')
    await fillProposal(page)
    await page.getByTestId('target-submit').click()
    await expect.poll(posts.count).toBe(1)
    await posts[ending](0)
    await expect(page.getByTestId(ending === 'take' ? 'target-done' : 'target-error')).toBeVisible()
    await page.waitForTimeout(200)
    await expect(page.getByTestId('said-proposal')).toHaveCount(0)
  })
}

test('from 768 a proposal that fails after its window was closed is said', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  const gw = freshGateway()
  await signIn(page, gw)
  const posts = await held(page, '**/api/v1/target', 'POST')
  await page.getByTestId('target-open').click()
  await page.getByTestId('target-weight').first().fill('50')
  await page.getByTestId('target-weight').nth(1).fill('50')
  await page.getByTestId('target-submit').click()
  await expect.poll(posts.count).toBe(1)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('target-dialog')).toBeHidden()
  await posts.fail(0)
  await expect(page.getByTestId('said-proposal')).toContainText('목표를 제안하지 못했습니다')
})

// --------------------------------------------------------------------------------------------- F: the passkey step

test('the passkey step is no wait for an answer: the slow line counts from the request itself', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await signIn(page, gw)
  const options = await held(page, '**/api/v1/auth/options', 'POST')
  const posts = await held(page, '**/api/v1/target', 'POST')
  await fillProposal(page)
  await page.getByTestId('target-submit').click()
  await expect.poll(options.count).toBe(1)
  await page.clock.fastForward(8_000)
  await expect(page.getByTestId('ask-slow')).toHaveCount(0)
  await options.take(0)
  await expect.poll(posts.count).toBe(1)
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'true')
  await page.clock.fastForward(7_000)
  await expect(page.getByTestId('ask-slow')).toHaveCount(0)
  await page.clock.fastForward(1_000)
  await expect(menu(page).getByTestId('ask-slow')).toContainText('목표 제안 요청에 아직 답이 없습니다')
  await posts.take(0)
  await expect(page.getByTestId('target-done')).toBeVisible()
})

// ------------------------------------------------------------------------- G, H and I: where the words and lines stand

for (const [width, height, scale] of [[390, 844, 100], [320, 700, 100], [390, 844, 200], [320, 700, 200]] as const) {
  test(`the halt screen says it is sending in its card without moving the button, at ${width} and ${scale}%`, async ({ page }) => {
    await page.clock.install()
    await page.setViewportSize({ width, height })
    await open(page, freshGateway())
    await page.addStyleTag({ content: `:root { font-size: ${scale}% }` })
    await heldHalts(page)
    await openMenu(page)
    await row(page, 'phone-menu-halt').click()
    const button = page.getByTestId('halt-confirm')
    await button.scrollIntoViewIfNeeded()
    const at = () => button.evaluate((el) => [el.getBoundingClientRect().x, el.getBoundingClientRect().y, el.getBoundingClientRect().width].map(Math.round))
    await page.waitForTimeout(300)
    const before = await at()
    await button.click()
    const said = page.getByTestId('halt-state')
    await expect(said).toHaveText(`${SENDING}.`)
    await expect(said).toBeVisible()
    await expect(page.getByTestId('halt-sheet').getByText('주문을 정지할까요?', { exact: false })).toBeHidden()
    await expect(page.getByTestId('halt-sending')).toHaveCount(0)
    expect(await at()).toEqual(before)
    const card = (await said.locator('xpath=ancestor::div[contains(@class, "phmenu__card")][1]').boundingBox())!
    expect((await button.boundingBox())!.y - (card.y + card.height)).toBeLessThan(20)
    await page.clock.fastForward(8_000)
    await expect(button).toHaveText('다시 보내기')
    await expect(page.getByTestId('halt-sending')).toHaveCount(0)
    expect(await at()).toEqual(before)
  })
}

for (const width of [390, 320] as const) {
  test(`the line at the top stands a card's gap below the status bar, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    await open(page, gw)
    await page.addStyleTag({ content: ':root { --safe-t: 59px }' })
    await heldHalts(page)
    const button = page.getByTestId('phone-menu-open')
    const was = (await button.boundingBox())!.y
    await pressHalt(page)
    await back(page).click()
    await closeButton(page).click()
    const line = (await page.getByTestId('halt-sending').boundingBox())!
    expect(Math.round(line.y)).toBe(59 + 12)
    expect((await button.boundingBox())!.y).toBe(was)
    // On a tab with a title, the title and the button stay where they stand to each other.
    await tab(page, 'market')
    const title = (await page.getByTestId('phone-head').boundingBox())!
    expect(title.y).toBe(59)
    expect((await button.boundingBox())!.y).toBe(was)
    expect((await page.getByTestId('halt-sending').boundingBox())!.y).toBeGreaterThanOrEqual(title.y + title.height)
  })
}

/** Every bracketed part under `area` is one piece on one line, its brackets with it. */
async function bracketsWhole(page: Page, area: string, text: string): Promise<void> {
  const part = page.locator(`${area} .acct-when`, { hasText: text })
  await expect(part.first()).toHaveText(text)
  expect(await part.evaluateAll((nodes) => nodes.map((node) => node.getClientRects().length))).toEqual(await part.evaluateAll((nodes) => nodes.map(() => 1)))
}

for (const [width, scale] of [[320, 100], [390, 200], [320, 200]] as const) {
  test(`what is in brackets stays with its brackets, at ${width} and ${scale}%`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    setHalted(gw)
    await open(page, gw)
    await page.addStyleTag({ content: `:root { font-size: ${scale}% }` })
    await openMenu(page)
    await bracketsWhole(page, '[data-testid="menu-halted"]', '(한국 시간)')
    await row(page, 'phone-menu-target').click()
    await bracketsWhole(page, '[data-testid="target-pending"]', '(한국 시간)')
    await closeButton(page).click()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await tab(page, 'market')
    await openMenu(page)
    await bracketsWhole(page, '[data-testid="menu-unread"]', '(HTTP_500)')
    gw.force.set('POST /api/v1/halt', { status: 500 })
    await row(page, 'phone-menu-halt').click()
    await page.getByTestId('halt-confirm').click()
    await bracketsWhole(page, '[data-testid="halt-failed"]', '(HTTP_500)')
  })
}

// --------------------------------------------- A taken halt beside the other cards of the home (#184), and no word to place

/** Before the synthetic plan's cutoff, so that its words are the ones that say to place. */
const BEFORE_CUTOFF = new Date('2000-01-03T16:00:00.000Z')
/** The words that say to place an order, on any screen. */
const PLACING = /토스 앱|까지 낼 수 있습니다|환전하기|매도만 먼저|리밸런스 탭/

/** Every read fails from here on, as with the connection gone; what is sent still goes where it did. */
async function loseReads(page: Page) {
  const gone = (route: Route) => (route.request().method() === 'GET' ? route.abort('internetdisconnected') : route.fallback())
  await page.route('**/api/v1/**', gone)
  return () => page.unroute('**/api/v1/**', gone)
}

async function planGateway(page: Page, funded: boolean): Promise<FakeGateway> {
  const gw = withSell()
  gw.plan.plan.funded = funded
  await page.clock.install({ time: BEFORE_CUTOFF })
  return gw
}

const money = (funded: boolean): string => (funded ? 'with a funded plan' : 'short of dollars')

async function saysTakenOnPhone(page: Page): Promise<void> {
  const card = page.getByTestId('home-status')
  await expect(card).toHaveAttribute('data-says', 'halt')
  await expect(card.locator('.phome__title')).toHaveText('정지 요청은 받아들여졌습니다.')
  await expect(card).not.toContainText(PLACING)
  for (const id of ['plan-open', 'leg-row', 'check-first', 'home-no-orders-note']) await expect(page.getByTestId(id), id).toHaveCount(0)
  // The card says it, so the line above is not there twice.
  await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
}

for (const funded of [true, false]) {
  test(`an accepted halt is the card when the connection is lost right after, and a halt read stays through later failures, ${money(funded)}`, async ({ page }) => {
    await open(page, await planGateway(page, funded))
    await expect(page.getByTestId('plan-open')).toBeVisible()
    const halts = await heldHalts(page)
    await pressHalt(page)
    await closeButton(page).click()
    const connect = await loseReads(page)
    await halts.take(0)
    const card = page.getByTestId('home-status')
    await expect(card).toContainText('상태를 다시 읽지 못했습니다')
    await saysTakenOnPhone(page)
    await expect(page.getByTestId('home')).not.toContainText(PLACING)
    await connect()
    await card.getByTestId('retry').click()
    await expect(card.locator('.phome__title')).toHaveText('주문 정지됨')
    await loseReads(page)
    await comeBack(page)
    await expect(card).toContainText('다시 읽지 못했습니다')
    await expect(card.locator('.phome__title')).toHaveText('주문 정지됨')
    await expect(card).not.toContainText(PLACING)
  })

  test(`a halt taken from the line in the plan's sheet takes the words to place out of it, ${money(funded)}`, async ({ page }) => {
    await open(page, await planGateway(page, funded))
    await expect(page.getByTestId('plan-open')).toBeVisible()
    const halts = await heldHalts(page)
    await pressHalt(page)
    await halts.fail(0)
    await closeButton(page).click()
    await page.getByTestId('plan-open').click()
    const sheet = page.getByTestId('plan-sheet')
    await expect(sheet.getByTestId(funded ? 'manual-guide' : 'plan-ways')).toBeVisible()
    await loseReads(page)
    await sheet.getByTestId('halt-resend').click()
    await halts.take(1)
    await expect(sheet.getByTestId('plan-reference')).toContainText('주문 정지 중이라 참고용입니다')
    for (const id of ['manual-guide', 'check-first', 'plan-ways', 'skip-button']) await expect(sheet.getByTestId(id), id).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await saysTakenOnPhone(page)
    await expect(page.getByTestId('home-status')).toBeFocused()
  })
}

for (const answer of ['fails', 'is refused for want of a session'] as const) {
  test(`a halt that ${answer} while the connection is lost is said above, and no card claims it`, async ({ page }) => {
    await open(page, await planGateway(page, true))
    await expect(page.getByTestId('plan-open')).toBeVisible()
    await loseReads(page)
    await comeBack(page)
    const card = page.getByTestId('home-status')
    await expect(card.locator('.phome__title')).toHaveText('Mac에 연결하지 못했습니다')
    const halts = await heldHalts(page)
    await pressHalt(page)
    await expect.poll(halts.count).toBe(1)
    if (answer === 'fails') {
      await halts.fail(0)
      await closeButton(page).click()
      await expect(page.getByTestId('halt-failed')).toContainText('주문 정지 요청이 실패했습니다')
      await expect(page.getByTestId('halt-resend')).toBeVisible()
      await expect(card.locator('.phome__title')).toHaveText('Mac에 연결하지 못했습니다')
    } else {
      await halts.refuse(0)
      await expect(page.getByTestId('halt-failed')).toContainText(REFUSED)
      await expect(page.getByTestId('login')).toBeVisible()
    }
    await expect(page.locator('[data-says="halt"]')).toHaveCount(0)
    await expect(page.getByTestId('halt-accepted')).toHaveCount(0)
  })
}

for (const width of [844, 1180]) {
  for (const funded of [true, false]) {
    test(`a halt accepted on the phone with the connection lost is still said first at ${width}, ${money(funded)}`, async ({ page }) => {
      await open(page, await planGateway(page, funded))
      await expect(page.getByTestId('plan-open')).toBeVisible()
      const halts = await heldHalts(page)
      await pressHalt(page)
      await closeButton(page).click()
      const connect = await loseReads(page)
      await halts.take(0)
      await saysTakenOnPhone(page)
      await page.setViewportSize({ width, height: width === 844 ? 390 : 820 })
      const line = page.getByTestId('halt-accepted')
      await expect(line).toContainText('정지 요청은 받아들여졌습니다')
      await expect(line).toBeInViewport()
      await expect(page.getByTestId('account')).not.toContainText(PLACING)
      await connect()
      await page.getByTestId('account').getByRole('button', { name: '다시 시도' }).click()
      const card = page.locator('.acct-state[data-testid="home-status"]')
      await expect(card).toContainText('주문 정지됨')
      await expect(card).not.toContainText(PLACING)
    })

    for (const screen of ['home', 'rebalance'] as const) {
      test(`an accepted halt leaves no word to place on the ${width} ${screen} that had the plan, ${money(funded)}`, async ({ page }) => {
        const gw = await planGateway(page, funded)
        await open(page, gw)
        await expect(page.getByTestId('plan-open')).toBeVisible()
        const halts = await heldHalts(page)
        await pressHalt(page)
        await page.setViewportSize({ width, height: width === 844 ? 390 : 820 })
        if (screen === 'rebalance') {
          await expect(page.locator('.acct-state[data-testid="home-status"]')).toContainText(PLACING)
          // The read of the tab change is in before the connection goes.
          const read = page.waitForResponse('**/api/v1/status')
          await page.evaluate(() => void (window.location.hash = '#/rebalance'))
          await (await read).finished()
          await expect(page.getByTestId('rebalance-reading')).toHaveCount(0)
        }
        const account = page.getByTestId('account')
        const card = page.locator('.acct-state[data-testid="home-status"]')
        if (screen === 'home') await expect(card).toContainText(PLACING)
        else await expect(account.getByTestId(funded ? 'manual-guide' : 'plan-funding')).toContainText(PLACING)
        const connect = await loseReads(page)
        await halts.take(0)
        const said = screen === 'home' ? card : account.getByTestId('rebalance-halt-taken')
        await expect(said).toContainText('정지 요청은 받아들여졌습니다. ')
        await expect(said).toContainText('상태를 다시 읽지 못했습니다')
        await expect(said).toHaveAttribute('data-says', 'halt')
        await expect(said).toBeInViewport()
        await expect(account).not.toContainText(PLACING)
        for (const id of ['manual-guide', 'check-first', 'skip-button', 'status-unread', 'halt-accepted']) await expect(page.getByTestId(id), id).toHaveCount(0)
        if (screen === 'rebalance') await expect(account.getByTestId('manual-not-now')).toContainText('주문 정지 중입니다')
        await connect()
        await said.getByRole('button', { name: '다시 시도' }).click()
        if (screen === 'home') {
          await expect(card).toContainText('주문 정지됨')
          await expect(card).not.toContainText('정지 요청은')
          await expect(card).toBeFocused()
        } else {
          await expect(account.getByTestId('rebalance-halted')).toBeVisible()
          await expect(account.getByTestId('rebalance-halt-taken')).toHaveCount(0)
          await expect(page.getByTestId('rebalance-title')).toBeFocused()
        }
        await expect(account).not.toContainText(PLACING)
      })
    }
  }
}

for (const failing of ['the status alone', 'every read'] as const) {
  test(`the accepted halt's card says the Mac is out of reach only when nothing answered: ${failing} fails`, async ({ page }) => {
    await open(page, await planGateway(page, true))
    await expect(page.getByTestId('plan-open')).toBeVisible()
    const halts = await heldHalts(page)
    await pressHalt(page)
    await closeButton(page).click()
    if (failing === 'every read') await loseReads(page)
    else await page.route('**/api/v1/status', (route) => route.abort('internetdisconnected'))
    await halts.take(0)
    const card = page.getByTestId('home-status')
    await expect(card).toContainText('상태를 다시 읽지 못했습니다')
    // The account and the plan are read again, as on a return to the app.
    await comeBack(page)
    if (failing === 'every read') {
      await expect(card).toContainText('Mac의 서비스는 보통')
    } else {
      await expect(card).toContainText('잠시 뒤 다시 시도하세요')
      await expect(card).not.toContainText('Mac의 서비스는')
      await expect(card.getByRole('button', { name: 'Mac에 연결하지 못했습니다 설명' })).toHaveCount(0)
    }
    await saysTakenOnPhone(page)
  })
}

// ------------------------------------------------------- A halt that was read, where there is no status to show

const KNOWN = '주문 정지됨 · 마지막으로 읽은 값'

async function knownStandsFirst(page: Page): Promise<void> {
  const known = page.getByTestId('known-halt')
  await expect(known).toHaveText(new RegExp(KNOWN))
  await expect(known).toBeInViewport()
  const failure = page.getByTestId('gateway-error').or(page.locator('.acct-error')).first()
  await expect(failure).toBeVisible()
  const box = (await known.boundingBox())!
  // The two are two boxes, not one (#189).
  expect((await failure.boundingBox())!.y - (box.y + box.height)).toBeGreaterThanOrEqual(8)
}

for (const [width, height] of [
  [390, 844],
  [844, 390],
  [1180, 820],
] as const) {
  for (const halted of [true, false]) {
    test(`a ${halted ? 'halt that was read stands first' : 'read without a halt says none'} when the home comes back without a connection, at ${width}`, async ({ page }) => {
      const gw = freshGateway()
      if (halted) setHalted(gw)
      await page.setViewportSize({ width, height })
      // From 768 the bare address is another tab.
      await open(page, gw, '#/home')
      await expect(page.getByTestId('home-status')).toBeVisible()
      await expect(page.getByTestId('home-status')).not.toContainText('확인하는 중')
      await tab(page, 'market')
      const connect = await loseReads(page)
      await tab(page, 'home')
      if (halted) await knownStandsFirst(page)
      else {
        await expect(page.getByTestId('account')).toContainText('연결하지 못했습니다')
        await expect(page.getByTestId('known-halt')).toHaveCount(0)
      }
      await connect()
      await page.getByTestId('account').getByRole('button', { name: '다시 시도' }).click()
      await expect(page.getByTestId('home-status')).toBeVisible()
      await expect(page.getByTestId('known-halt')).toHaveCount(0)
    })
  }
}

test('from 768 a halt that was read stands first when a tab of the account cannot be read, and goes with the session', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await page.setViewportSize({ width: 1180, height: 820 })
  await open(page, gw, '#/home')
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  const connect = await loseReads(page)
  await page.evaluate(() => void (window.location.hash = '#/rebalance'))
  await knownStandsFirst(page)
  // The screen is named after its tab, with room under the name, and the halt wears the stop colour (#189).
  const title = page.getByTestId('account').getByRole('heading', { level: 1 })
  await expect(title).toHaveText('리밸런스')
  const named = (await title.boundingBox())!
  expect((await page.getByTestId('known-halt').boundingBox())!.y - (named.y + named.height)).toBeGreaterThanOrEqual(8)
  expect(await page.getByTestId('known-halt').evaluate((el) => getComputedStyle(el).borderTopColor)).toBe('rgb(201, 0, 20)')
  await connect()
  gw.session = false
  await page.getByTestId('account').getByRole('button', { name: '다시 시도' }).click()
  await expect(page.getByTestId('login')).toBeVisible()
  await loseReads(page)
  await comeBack(page)
  await page.evaluate(() => void (window.location.hash = '#/home'))
  await expect(page.getByTestId('known-halt')).toHaveCount(0)
})

for (const width of [844, 1180]) {
  test(`turned to ${width} on the market tab, the line of a taken halt says that the home reads the state`, async ({ page }) => {
    await open(page, freshGateway(), '#/market')
    const halts = await heldHalts(page)
    await pressHalt(page)
    await closeButton(page).click()
    const reads = await heldReads(page)
    await halts.take(0)
    const line = page.getByTestId('halt-accepted')
    await expect(line).toContainText('상태를 읽는 중입니다')
    await page.setViewportSize({ width, height: width === 844 ? 390 : 820 })
    await expect(line).toContainText('홈을 열면 상태를 읽습니다')
    await expect(line).not.toContainText('읽는 중')
    reads.pass()
    await tab(page, 'home')
    await expect(page.locator('.acct-state[data-testid="home-status"]')).toContainText('주문 정지됨')
    await expect(line).toHaveCount(0)
  })
}
