// What the screens say with no connection or no login, and the one way to halt at every width (#197). Fake gateway,
// synthetic data only.

import type { Page, Route } from '@playwright/test'
import { callsTo, freshGateway, useGateway, withSell, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { expect, test } from './fixtures'

const PHONE = { width: 390, height: 844 }
const WIDE = { width: 1280, height: 900 }

const tab = (page: Page, id: string) => page.getByTestId(`tab-${id}`).click()
const shown = (page: Page, id: string) => page.locator(`[data-testid="${id}"]:visible`)

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

/** Takes the data files away until the answer is turned back. */
async function losable(page: Page, ...files: string[]): Promise<{ lost: boolean }> {
  const line = { lost: true }
  for (const file of files) await page.route(`**/data/${file}.json`, (route) => (line.lost ? route.abort('internetdisconnected') : route.fallback()))
  return line
}

/** Holds every request of one kind until the test lets it through or loses it. */
async function held(page: Page, pattern: string, method = 'GET') {
  const waiting: Route[] = []
  let holding = true
  await page.route(pattern, (route) => {
    if (route.request().method() !== method || !holding) return route.fallback()
    waiting.push(route)
  })
  return {
    count: () => waiting.length,
    async open(): Promise<void> {
      holding = false
      for (const route of waiting.splice(0)) await route.fallback()
    },
  }
}

test('each unanswered market retry gets its own timeout', async ({ page }) => {
  await page.clock.install()
  const line = await losable(page, 'market')
  await open(page, freshGateway(), '#/market')
  const retry = shown(page, 'unreached-retry')
  await expect(retry).toBeVisible()
  line.lost = false
  const requests = await held(page, '**/data/market.json')
  for (const attempt of [1, 2]) {
    await retry.click()
    await expect.poll(requests.count).toBe(attempt)
    await expect(retry).toBeDisabled()
    await page.clock.fastForward(8_100)
    await expect(retry).toBeEnabled()
  }
  await requests.open()
  await expect(retry).toHaveCount(0)
})

for (const viewport of [PHONE, WIDE]) {
  test.describe(`at ${viewport.width}: a tab first opened with no connection`, () => {
    test.use({ viewport })

    for (const [name, hash, files, card] of [
      ['the market', 'market', ['market'], 'market-unreached'],
      ['the backtest', 'lab', ['dataset', 'manifest'], 'unreached'],
      ['the forecast', 'forecast', ['dataset', 'manifest'], 'unreached'],
    ] as const) {
      test(`${name} says the Mac was not reached, and reads again on a press`, async ({ page }) => {
        const line = await losable(page, ...files)
        await open(page, freshGateway(), `#/${hash}`)
        const said = shown(page, card)
        await expect(said).toContainText('Mac에 연결하지 못했습니다')
        await expect(said).toContainText('1~2분')
        // The words for a build that has no data are for a file that is not there.
        await expect(page.locator('body')).not.toContainText('VITE_DATA_BASE_URL')
        await expect(page.locator('body')).not.toContainText('재배포')
        await expect(shown(page, 'missing-data')).toHaveCount(0)

        // Still no connection: the press stays where it was.
        const retry = shown(page, 'unreached-retry')
        await retry.focus()
        await page.keyboard.press('Enter')
        await expect(retry).toHaveText('다시 시도')
        await expect(retry).toBeFocused()
        await expect(said).toBeVisible()

        line.lost = false
        await page.keyboard.press('Enter')
        await expect(said).toHaveCount(0)
        await expect(shown(page, 'missing-data')).toHaveCount(0)
        await expect(page.getByTestId(`tab-${hash}`)).toBeFocused()
      })
    }
  })
}

test.describe('on a phone', () => {
  test.use({ viewport: PHONE, hasTouch: true })

  test('the home names only the tabs that hold their data while the Mac is out of reach', async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/status', { status: 502 })
    await open(page, gw)
    const said = page.locator('.phome__open')
    // Both the market's and the backtest's data are read when their tab is first opened.
    await expect(said).toHaveCount(0)
    await tab(page, 'market')
    await expect(page.getByTestId('phone-market-list').first()).toBeVisible()
    await tab(page, 'home')
    await expect(said).toHaveText('시장은 연결 없이도 볼 수 있습니다.')
    await tab(page, 'lab')
    await expect(page.getByTestId('display')).toBeVisible()
    await tab(page, 'home')
    await expect(said).toHaveText('시장과 백테스트는 연결 없이도 볼 수 있습니다.')
  })

  test('the home names no tab when none holds its data', async ({ page }) => {
    await losable(page, 'dataset', 'manifest', 'market')
    const gw = freshGateway()
    gw.force.set('GET /api/v1/status', { status: 502 })
    await open(page, gw)
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    await expect(page.locator('.phome__open')).toHaveCount(0)
  })

  test('내 메뉴 says of a Mac out of reach what the home says', async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/status', { status: 502 })
    await open(page, gw, '#/market')
    await page.getByTestId('phone-menu-open').click()
    await expect(page.getByTestId('menu-unread')).toContainText('Mac에 연결하지 못했습니다. Mac의 서비스는 보통 1~2분 안에 다시 켜집니다.')
  })

  test('without a login the home names the market and the backtest alone', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    await open(page, gw)
    await expect(page.getByTestId('login')).toContainText('시장과 백테스트는 로그인 없이도 볼 수 있습니다.')
    await expect(page.getByTestId('login')).not.toContainText('전망')
  })

  for (const id of ['market', 'lab', 'forecast', 'home']) {
    test(`after the session ended, 내 메뉴 on ${id} asks for a login and does not read as not halted`, async ({ page }) => {
      const gw = freshGateway()
      setHalted(gw)
      await open(page, gw)
      await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
      gw.session = false
      await tab(page, id === 'home' ? 'market' : id)
      if (id === 'home') await tab(page, 'home')
      await page.getByTestId('phone-menu-open').click()
      const card = page.getByTestId('menu-anon')
      await expect(card).toContainText('로그인이 필요합니다')
      await expect(card).toContainText('주문이 정지됐는지는 로그인해야 알 수 있습니다.')
      const menu = page.getByTestId('phone-menu')
      await expect(menu).not.toContainText('주문 정지됨')
      await expect(menu).not.toContainText('정상')
      await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
      await page.getByTestId('menu-login').focus()
      await page.keyboard.press('Enter')
      await expect(menu).toBeHidden()
      // On the home the login is behind the menu; from another tab the press lands on the home, drawn after a read.
      await expect(page.getByTestId('login-button')).toBeVisible()
      await expect(page.getByTestId(id === 'home' ? 'login-button' : 'tab-home')).toBeFocused()
    })
  }

  for (const [late, ...paths] of [
    ['the status', 'status'],
    ['the account and the plan', 'account', 'plans/current'],
  ] as const) {
    test(`the title changes once while everything is read again, with ${late} last`, async ({ page }) => {
      const gw = freshGateway()
      await open(page, gw)
      await expect(page.getByTestId('home-total')).toBeVisible()
      const title = page.getByTestId('home-status').locator('.phome__title')
      await expect(title).toBeVisible()
      const quiet = await title.innerText()
      for (const path of ['status', 'account', 'plans/current']) gw.force.set(`GET /api/v1/${path}`, { status: 502 })
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      const down = 'Mac에 연결하지 못했습니다'
      await expect(title).toHaveText(down)

      // Every title the card takes from here on.
      await page.evaluate(() => {
        const seen: string[] = ((window as unknown as { titles: string[] }).titles = [])
        const note = (): void => {
          const now = document.querySelector('[data-testid="home-status"] .phome__title')?.textContent ?? ''
          if (now !== seen[seen.length - 1]) seen.push(now)
        }
        note()
        new MutationObserver(note).observe(document.body, { childList: true, subtree: true, characterData: true })
      })
      gw.force.clear()
      const last = await Promise.all(paths.map((path) => held(page, `**/api/v1/${path}`)))
      await page.getByTestId('retry').click()
      for (const read of last) await expect.poll(read.count).toBeGreaterThan(0)
      await page.waitForTimeout(300)
      await expect(title).toHaveText(down)
      for (const read of last) await read.open()
      await expect(title).toHaveText(quiet)
      expect(await page.evaluate(() => (window as unknown as { titles: string[] }).titles)).toEqual([down, quiet])
    })
  }

  for (const lost of ['status', 'plans/current']) {
    test(`only the account was out, and then the ${lost} is: nothing says to place an order while the account is still read`, async ({ page }) => {
      const gw = withSell()
      gw.plan.plan.funded = true
      // Before the fixture plan's cutoff, so that its orders can be placed.
      await page.clock.install({ time: new Date('2000-01-03T16:00:00.000Z') })
      const comeBack = () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
      await open(page, gw)
      const card = page.getByTestId('home-status')
      const placing = card.getByText(/토스 앱/)
      await expect(placing.first()).toBeVisible()
      gw.force.set('GET /api/v1/account', { status: 502 })
      await comeBack()
      await expect(page.getByTestId('home-asof')).toContainText('마지막으로 읽은 값')
      await expect(placing.first()).toBeVisible()

      // The order sheet stays open over it: it goes by the same words.
      await page.getByTestId('plan-open').click()
      const sheet = page.getByTestId('plan-sheet')
      await expect(sheet).toContainText('토스 앱에서 직접 내기')
      const account = await held(page, '**/api/v1/account')
      gw.force.set(`GET /api/v1/${lost}`, { status: 502 })
      await comeBack()
      await expect.poll(account.count).toBeGreaterThan(0)
      await expect(card.locator('.phome__title')).toHaveText(lost === 'status' ? '상태를 다시 읽지 못했습니다' : '계획을 다시 읽지 못했습니다')
      await expect(placing).toHaveCount(0)
      await expect(sheet).toBeVisible()
      await expect(sheet).not.toContainText('토스 앱에서 직접 내기')
      await account.open()
    })
  }

  test('with the status alone out, reading again does not call the Mac out of reach', async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw)
    await expect(page.getByTestId('home-total')).toBeVisible()
    const title = page.getByTestId('home-status').locator('.phome__title')
    gw.force.set('GET /api/v1/status', { status: 502 })
    await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
    await expect(title).toHaveText('상태를 다시 읽지 못했습니다')
    const reads = await Promise.all(['status', 'account', 'plans/current'].map((path) => held(page, `**/api/v1/${path}`)))
    await page.getByTestId('retry').click()
    for (const read of reads) {
      await expect.poll(read.count).toBeGreaterThan(0)
      await expect(title).toHaveText('상태를 다시 읽지 못했습니다')
      await read.open()
    }
    await expect(title).toHaveText('상태를 다시 읽지 못했습니다')
  })
})

test.describe('from 768: the halt goes the phone’s way', () => {
  test.use({ viewport: WIDE })

  const question = (page: Page) => page.getByRole('group', { name: '주문 정지 확인' })

  async function ask(page: Page, gw: FakeGateway): Promise<void> {
    // From 768 the bare address opens the backtest.
    await open(page, gw, '#/home')
    await expect(page.getByTestId('home-total')).toBeVisible()
    await page.getByTestId('halt-button').click()
  }

  test('the keyboard: the question takes the focus, 취소 gives it back, and a taken halt leaves it on the state', async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw, '#/home')
    await expect(page.getByTestId('home-total')).toBeVisible()
    await page.getByTestId('halt-button').focus()
    await page.keyboard.press('Enter')
    await expect(question(page)).toBeFocused()
    // A second Enter on the question halts nothing.
    await page.keyboard.press('Enter')
    expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(0)
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('halt-confirm')).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('halt-button')).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'halted')
    await expect(page.getByTestId('home-status')).toBeFocused()
    await expect(question(page)).toHaveCount(0)
    expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(1)
  })

  test('taken, but the state not read: every tab says it', async ({ page }) => {
    const gw = freshGateway()
    await ask(page, gw)
    gw.force.set('GET /api/v1/status', { status: 502 })
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('home-status')).toContainText('정지 요청은 받아들여졌습니다.')
    await expect(page.getByTestId('home-status')).toContainText('상태를 다시 읽지 못했습니다.')
    await expect(page.getByTestId('halt-button')).toHaveCount(0)
    for (const id of ['market', 'lab', 'forecast']) {
      await tab(page, id)
      await expect(page.getByTestId('halt-accepted'), id).toContainText('정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다.')
    }
  })

  test('no answer: it is said, on every tab, and can be sent again', async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await ask(page, gw)
    const halts = await held(page, '**/api/v1/halt', 'POST')
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('halt-state')).toContainText('정지를 보내는 중입니다. 아직 답이 없습니다.')
    await expect(page.getByTestId('halt-confirm')).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByTestId('halt-confirm')).toBeFocused()
    await expect(page.getByTestId('halt-sending')).toHaveCount(0)
    await tab(page, 'market')
    await expect(page.getByTestId('halt-sending')).toContainText('아직 답이 없습니다')
    await tab(page, 'home')
    await page.clock.fastForward(8_000)
    await page.getByTestId('halt-resend').click()
    await expect.poll(halts.count).toBe(2)
    await halts.open()
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await expect(page.getByTestId('halt-sending')).toHaveCount(0)
  })

  test('a failure is said, and the question stays to send it again', async ({ page }) => {
    const gw = freshGateway()
    await ask(page, gw)
    gw.force.set('POST /api/v1/halt', { status: 500, body: { error: 'INTERNAL' } })
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('halt-failed')).toContainText('주문 정지 요청이 실패했습니다. Mac이 오류를 돌려주었습니다(INTERNAL).')
    await expect(page.getByTestId('halt-confirm')).toHaveText('지금 정지')
    await expect(page.getByTestId('halt-confirm')).toBeFocused()
    await expect(page.getByTestId('halt-resend')).toHaveCount(0)
    await tab(page, 'market')
    await expect(page.getByTestId('halt-failed')).toBeVisible()
    gw.force.clear()
    await page.getByTestId('halt-resend').click()
    await tab(page, 'home')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'halted')
  })

  test('a return while the first status read is still open reads again, and the older answer does not win', async ({ page }) => {
    const gw = freshGateway()
    await useGateway(page, gw)
    const before = JSON.stringify(gw.status)
    let first: Route | null = null
    await page.route('**/api/v1/status', (route) => {
      if (first) return route.fallback()
      first = route
    })
    await page.goto('/#/home')
    await expect.poll(() => first !== null).toBe(true)
    // Halted on the Mac while the app was away; the first read had been answered before that.
    setHalted(gw)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await first!.fulfill({ contentType: 'application/json', body: before })
    await page.waitForTimeout(300)
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    await expect(page.getByTestId('halt-button')).toHaveCount(0)
  })

  test('a resume the account import read ends the known halt', async ({ page }) => {
    const gw = freshGateway()
    setHalted(gw)
    await open(page, gw, '#/home')
    await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
    gw.status = { ...gw.status, halted: false, haltCodes: [], haltedAt: null, haltedBy: null }
    await tab(page, 'forecast')
    await page.getByTestId('fc-account-open').click()
    await expect(page.getByTestId('fc-account-amount')).toBeVisible()
    for (const path of ['status', 'account', 'plans/current']) gw.force.set(`GET /api/v1/${path}`, { status: 502 })
    await tab(page, 'home')
    await expect(page.getByText('Mac에 연결하지 못했습니다').first()).toBeVisible()
    await expect(page.getByTestId('known-halt')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('주문 정지됨')
  })
})
