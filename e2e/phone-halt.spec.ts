// The halt on the phone when answers hang, fail, arrive late or out of order (#188), and the menu's other requests that
// cannot be taken back. Whatever happens, the owner can see what is known, leave the sheet and send the halt again. Fake
// gateway (synthetic examples) only; the order of the answers is the test's.

import type { Page, Route } from '@playwright/test'
import { addVirtualAuthenticator, callsTo, freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test } from './fixtures'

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

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

async function openMenu(page: Page): Promise<void> {
  await page.getByTestId('phone-menu-open').click()
  await expect(menu(page)).toBeVisible()
}

async function pressHalt(page: Page): Promise<void> {
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
}

/** Each request of one kind waits until the test lets it through, loses it or answers it. */
async function held(page: Page, pattern: string, method: string) {
  const waiting: Route[] = []
  let holding = true
  await page.route(pattern, async (route) => {
    if (route.request().method() !== method || !holding) return route.fallback()
    waiting.push(route)
  })
  return {
    count: () => waiting.length,
    take: (at: number) => waiting[at]!.fallback(),
    lose: (at: number) => waiting[at]!.abort('internetdisconnected'),
    fail: (at: number) => waiting[at]!.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }),
    /** Lets everything through from here on. */
    async open(): Promise<void> {
      holding = false
      for (const route of waiting.splice(0)) await route.fallback()
    },
  }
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
    await expect(menu(page).getByTestId('halt-sending')).toContainText(SENDING)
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
    for (const id of ['market', 'lab', 'home']) {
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
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  await page.getByTestId('target-weight').first().fill('50')
  await page.getByTestId('target-weight').nth(1).fill('50')
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('target-submit').click()
  await expect(page.getByTestId('target-done')).toContainText('제안했습니다')
  await page.waitForTimeout(300)
  await expect(page.getByTestId('target-done')).toBeVisible()
  await expect(page.getByTestId('target-weight').first()).toHaveValue('50')
})

test('while a cancel is not answered it cannot be kept, then the sheet can be left with the request said', async ({ page }) => {
  await page.clock.install()
  const gw = freshGateway()
  await open(page, gw)
  const cancels = await held(page, '**/api/v1/target/pending?*', 'DELETE')
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(1)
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
  const cancels = await held(page, '**/api/v1/target/pending?*', 'DELETE')
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-cancel').click()
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(1)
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
  gw.target = JSON.parse(JSON.stringify(examples.target))
  await open(page, gw)
  await tab(page, 'home')
  await expect(page.getByTestId('target-open')).toBeVisible()
  const reads = callsTo(gw, 'GET', '/api/v1/target').length
  await page.getByTestId('target-open').click()
  const dialog = page.getByTestId('target-dialog')
  await expect(dialog.getByTestId('target-symbol').first()).toBeVisible()
  expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="target-dialog"]') !== null && document.activeElement?.tagName !== 'DIALOG')).toBe(true)
  expect(callsTo(gw, 'GET', '/api/v1/target')).toHaveLength(reads + 1)
})
