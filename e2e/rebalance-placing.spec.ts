// The rebalance screen from 768 says to place a plan's orders only while they may be placed (#169), and a notification
// tapped over an open screen reads the status and the plan again (#170), as coming back to the app does (#191). Fake gateway (synthetic examples) only.

import type { Page } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway, withSell } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 1024, height: 900 } })

/** The example plan's cutoff: 05:50 on 4 January 2000 in Korea. */
const CUTOFF = Date.parse('2000-01-03T20:50:00.000Z')
const PLACE = /토스 앱에서 직접|그대로 토스 앱|낼 수 있습니다|환전하기/
const STATUS = '/api/v1/status'
const PLAN = '/api/v1/plans/current'

const screen = (page: Page) => page.getByTestId('rebalance')
const guide = (page: Page) => page.getByTestId('manual-guide')
const notNow = (page: Page) => page.getByTestId('manual-not-now')

/** The word the service worker sends an open window when a notification is tapped. */
const tapped = (page: Page) => page.evaluate(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { pbl: 'notification' } })))

function funded(): FakeGateway {
  const gw = freshGateway()
  gw.plan.plan.funded = true
  return gw
}

/** The app coming back to the front. */
const comeBack = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))

/** The example plan with these legs, by side and match. */
function withLegs(gw: FakeGateway, ...legs: [side: string, match: string][]): FakeGateway {
  const [first] = gw.plan.plan.legs
  gw.plan.plan.legs = legs.map(([side, match], i) => ({ ...first, legNo: i + 1, symbol: `S${i + 1}`, side, match }))
  return gw
}

async function open(page: Page, gw: FakeGateway, hash = '#/rebalance'): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

/** Holds the answers of `path` until the returned function is called. */
async function hold(page: Page, path: string): Promise<() => void> {
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**${path}`, async (route) => {
    await held
    await route.fallback()
  })
  return release
}

test.describe('placing by hand (#169)', () => {
  test('an open plan before its cutoff shows the steps', async ({ page }) => {
    await page.clock.setFixedTime(CUTOFF - 60_000)
    await open(page, funded())
    await expect(guide(page)).toContainText('그대로 토스 앱에서 냅니다')
  })

  const others: [string, (gw: FakeGateway) => void, number, string][] = [
    ['EXECUTING', (gw) => (gw.plan.plan.state = 'EXECUTING'), -60_000, '이미 모두 묶여'],
    ['DONE', (gw) => (gw.plan.plan.state = 'DONE'), -60_000, '“완료”'],
    ['SKIPPED', (gw) => (gw.plan.plan.state = 'SKIPPED'), -60_000, '“건너뜀”'],
    ['halted', setHalted, -60_000, '정지 중'],
    ['past its cutoff', () => {}, 60_000, '지금 내지 마세요'],
  ]
  for (const [name, change, at, says] of others) {
    test(`a plan that is ${name} says so, and nothing about placing it`, async ({ page }) => {
      await page.clock.setFixedTime(CUTOFF + at)
      const gw = funded()
      change(gw)
      await open(page, gw)
      await expect(page.getByTestId('plan')).toBeVisible()
      await expect(screen(page)).not.toContainText(PLACE)
      await expect(notNow(page)).toContainText(says)
    })
  }

  test('a screen left open over the cutoff takes the steps away and keeps the focus in their place', async ({ page }) => {
    await page.clock.install({ time: CUTOFF - 90_000 })
    await open(page, funded())
    await guide(page).getByRole('button', { name: '컷오프 설명' }).focus()
    await page.clock.fastForward(91_000)
    await expect(notNow(page)).toContainText('지금 내지 마세요')
    await expect(screen(page)).not.toContainText(PLACE)
    await expect(notNow(page)).toBeFocused()
  })
})

test.describe('a notification tapped over the open screen (#170)', () => {
  test.beforeEach(({ page }) => page.clock.setFixedTime(CUTOFF - 3_600_000))

  test('reads the status and the plan again and shows the new plan', async ({ page }) => {
    const gw = funded()
    await open(page, gw)
    await expect(guide(page)).toBeVisible()
    await page.getByTestId('contribution-usd').fill('10')
    const before = [STATUS, PLAN].map((path) => callsTo(gw, 'GET', path).length)
    gw.plan.plan.planId = '00000000000000000000000009'
    gw.plan.plan.legs[0].symbol = 'NEW'
    await tapped(page)
    await expect(page.getByTestId('leg-row')).toContainText('NEW')
    await expect(guide(page)).toBeVisible()
    expect([STATUS, PLAN].map((path) => callsTo(gw, 'GET', path).length)).toEqual(before.map((n) => n + 1))
    await expect(page.getByTestId('contribution-usd')).toHaveValue('10')
  })

  for (const path of [STATUS, PLAN]) {
    for (const isFunded of [true, false]) {
      test(`while ${path} of a ${isFunded ? 'funded' : 'short'} plan is read again nothing says to place it`, async ({ page }) => {
        const gw = isFunded ? funded() : withSell(funded())
        gw.plan.plan.funded = isFunded
        await open(page, gw)
        await expect(guide(page)).toBeVisible()
        const release = await hold(page, path)
        await tapped(page)
        await expect(notNow(page)).toContainText('다시 읽기 전에는 내지 마세요')
        await expect(page.getByTestId('rebalance-reading')).toBeVisible()
        await expect(screen(page)).not.toContainText(PLACE)
        release()
        await expect(guide(page)).toBeVisible()
        await expect(page.getByTestId('rebalance-reading')).toHaveCount(0)
      })
    }
  }

  test('a plan that could not be read again stays as the last one read, with nothing about placing it', async ({ page }) => {
    const gw = funded()
    await open(page, gw)
    await expect(guide(page)).toBeVisible()
    await page.getByTestId('skip-button').click()
    await page.getByTestId('skip-confirm').focus()
    gw.force.set(`GET ${PLAN}`, { status: 500 })
    for (const again of [tapped, comeBack]) {
      await again(page)
      await expect(page.getByTestId('plan-unread')).toContainText('계획을 다시 읽지 못했습니다')
      await expect(page.getByTestId('leg-row')).toBeVisible()
      await expect(notNow(page)).toHaveAttribute('data-why', 'unread')
      await expect(screen(page)).not.toContainText(PLACE)
      await expect(page.getByTestId('skip-button').or(page.getByTestId('skip-confirm')), 'an old plan is not skipped').toHaveCount(0)
      await expect.poll(() => page.evaluate(() => document.activeElement !== document.body), 'the focus is not lost').toBe(true)
      await expect(page.getByTestId('rebalance-reading')).toHaveCount(0)
    }
    gw.force.clear()
    await page.getByTestId('plan-retry').focus()
    await page.keyboard.press('Enter')
    await expect(guide(page)).toBeVisible()
    await expect(page.getByTestId('plan-unread')).toHaveCount(0)
    await expect(page.getByTestId('skip-button'), 'the confirmation is not left open').toBeVisible()
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body), 'the focus is not lost').toBe(true)
  })

  test('no plan, and a read that failed since: the error, not that there is none', async ({ page }) => {
    const gw = funded()
    const { plan } = gw.plan
    gw.plan.plan = null
    await open(page, gw)
    await expect(page.getByTestId('no-plan')).toBeVisible()
    gw.force.set(`GET ${PLAN}`, { status: 500 })
    await comeBack(page)
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    await expect(page.getByTestId('no-plan')).toHaveCount(0)
    gw.plan.plan = plan
    gw.force.clear()
    await page.getByTestId('retry').click()
    await expect(guide(page)).toBeVisible()
  })

  test('a status that could not be read again is said, and nothing says to place the plan until it is', async ({ page }) => {
    const gw = funded()
    await open(page, gw)
    await expect(guide(page)).toBeVisible()
    gw.force.set(`GET ${STATUS}`, { status: 500 })
    await tapped(page)
    await expect(page.getByTestId('status-unread')).toContainText('다시 읽지 못했습니다')
    await expect(notNow(page)).toHaveAttribute('data-why', 'unread')
    await expect(screen(page)).not.toContainText(PLACE)
    gw.force.clear()
    await page.getByTestId('status-retry').click()
    await expect(guide(page)).toBeVisible()
    await expect(page.getByTestId('status-unread')).toHaveCount(0)
  })

  test('the connection error screen is read again', async ({ page }) => {
    const gw = funded()
    gw.force.set(`GET ${STATUS}`, { status: 500 })
    await open(page, gw)
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    gw.force.clear()
    await tapped(page)
    await expect(guide(page)).toBeVisible()
  })

  test('the home reads again too, and says nothing about placing until it has', async ({ page }) => {
    const gw = funded()
    await open(page, gw, '#/home')
    const card = page.getByTestId('home-status')
    await expect(card).toContainText('토스 앱에서 직접 냅니다')
    gw.plan.plan.state = 'EXECUTING'
    const release = await hold(page, PLAN)
    await tapped(page)
    await expect(card).toHaveAttribute('data-state', 'unknown')
    await expect(card).not.toContainText(PLACE)
    release()
    await expect(card).toHaveAttribute('data-state', 'executing')
  })
})

test.describe('a plan placed in part (#191)', () => {
  test.beforeEach(({ page }) => page.clock.setFixedTime(CUTOFF - 3_600_000))

  test('some rows matched or of another quantity: each kind of row has its sentence', async ({ page }) => {
    await open(page, withLegs(funded(), ['SELL', 'matched'], ['SELL', 'different'], ['BUY', 'none']))
    await expect(guide(page)).toContainText('“아직 안 냄”인 줄은')
    await expect(guide(page)).toContainText('수량이 다른 주문이 이미 있으므로 다시 내지 않습니다')
    await expect(guide(page)).toContainText('내기 전에 토스 앱의 주문 목록에')
    await expect(guide(page)).toContainText('묶인 줄은 다시 내지 않습니다')
    await expect(guide(page)).not.toContainText('이 계획의 종목, 방향, 수량, 지정가를 그대로')
  })

  test('only a row of another quantity is left: nothing says to place it (#193)', async ({ page }) => {
    await open(page, withLegs(funded(), ['SELL', 'different']))
    await expect(notNow(page)).toHaveAttribute('data-why', 'placed')
    await expect(notNow(page)).toContainText('다시 내지 않습니다')
    await expect(page.getByTestId('leg-row')).toContainText('지정가 $10.00')
    await expect(screen(page)).not.toContainText('전에 냅니다')
  })

  test('every sell done and the buys left short of dollars: no sells-first way, on the plan or on the home', async ({ page }) => {
    const gw = withLegs(freshGateway(), ['SELL', 'matched'], ['BUY', 'none'])
    await open(page, gw)
    await expect(notNow(page)).toHaveAttribute('data-why', 'placed')
    await expect(page.getByTestId('plan-funding')).toContainText('환전하기')
    await expect(screen(page)).not.toContainText('매도만 먼저')
    await page.goto('/#/home')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'short')
    await expect(page.getByTestId('home-status')).not.toContainText('두 가지 길')
  })

  test('a skip whose answer was lost reads the plan again', async ({ page }) => {
    const gw = funded()
    await open(page, gw)
    await page.route('**/skip', (route) => {
      gw.plan.plan.state = 'SKIPPED'
      return route.abort()
    })
    await page.getByTestId('skip-button').click()
    await page.getByTestId('skip-confirm').click()
    await expect(notNow(page)).toContainText('“건너뜀”')
    await expect(screen(page)).not.toContainText(PLACE)
  })

  test('a skip whose answer was lost, and a plan that cannot be read after it: what went wrong stays, with no button', async ({ page }) => {
    const gw = funded()
    await open(page, gw)
    await page.route('**/skip', (route) => {
      gw.force.set(`GET ${PLAN}`, { status: 500 })
      return route.abort()
    })
    await page.getByTestId('skip-button').click()
    await page.getByTestId('skip-confirm').click()
    await expect(page.getByTestId('plan-unread')).toBeVisible()
    await expect(page.getByTestId('skip-error')).toBeVisible()
    await expect(page.getByTestId('skip-button').or(page.getByTestId('skip-confirm'))).toHaveCount(0)
  })
})

test.describe('coming back to the app (#191)', () => {
  for (const hash of ['#/rebalance', '#/home']) {
    test(`${hash} reads again and says nothing about placing until it has`, async ({ page }) => {
      await page.clock.setFixedTime(CUTOFF - 3_600_000)
      const gw = funded()
      await open(page, gw, hash)
      const place = page.getByText(hash === '#/home' ? /토스 앱에서 직접 냅니다/ : /그대로 토스 앱에서 냅니다/)
      await expect(place).toBeVisible()
      const paths = hash === '#/home' ? [STATUS, PLAN, '/api/v1/account'] : [STATUS, PLAN]
      const before = paths.map((path) => callsTo(gw, 'GET', path).length)
      const release = await hold(page, PLAN)
      await comeBack(page)
      await expect(place).toHaveCount(0)
      release()
      await expect(place).toBeVisible()
      expect(paths.map((path) => callsTo(gw, 'GET', path).length)).toEqual(before.map((n) => n + 1))
    })
  }

  test('a focused "?" among the steps has the focus again once they are back', async ({ page }) => {
    await page.clock.setFixedTime(CUTOFF - 3_600_000)
    const gw = withSell()
    await open(page, gw)
    const mark = guide(page).getByRole('button', { name: '컷오프 설명' })
    await mark.focus()
    const release = await hold(page, PLAN)
    await comeBack(page)
    await expect(notNow(page)).toBeFocused()
    release()
    await expect(mark).toBeFocused()
  })

  test('an older answer that arrives last does not cover the newer one', async ({ page }) => {
    await page.clock.setFixedTime(CUTOFF - 3_600_000)
    const gw = funded()
    await open(page, gw)
    await expect(guide(page)).toBeVisible()
    const old = JSON.stringify(gw.plan)
    let release = (): void => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let first = true
    await page.route(`**${PLAN}`, async (route) => {
      if (!first) return route.fallback()
      first = false
      await held
      await route.fulfill({ contentType: 'application/json', body: old }).catch(() => {})
    })
    await comeBack(page)
    await expect.poll(() => first).toBe(false)
    gw.plan.plan.state = 'EXECUTING'
    await tapped(page)
    await expect(notNow(page)).toContainText('이미 모두 묶여')
    release()
    await page.waitForTimeout(200)
    await expect(notNow(page)).toContainText('이미 모두 묶여')
  })

  test('a session that ended brings the login screen after a notification, with no plan left', async ({ page }) => {
    await page.clock.setFixedTime(CUTOFF - 3_600_000)
    const gw = funded()
    await open(page, gw)
    await expect(guide(page)).toBeVisible()
    gw.session = false
    await tapped(page)
    await expect(page.getByTestId('login-expired')).toBeVisible()
    await expect(page.getByTestId('plan')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(PLACE)
  })
})

test.describe('the clock (#191)', () => {
  test('a home left open over the cutoff stops saying to place the plan', async ({ page }) => {
    await page.clock.install({ time: CUTOFF - 90_000 })
    await open(page, funded(), '#/home')
    const card = page.getByTestId('home-status')
    await expect(card).toContainText('토스 앱에서 직접 냅니다')
    await page.clock.fastForward(91_000)
    await expect(card).toContainText('지금 내지 마세요')
    await expect(card).not.toContainText(PLACE)
  })

  for (const width of [1024, 390]) {
    test(`at ${width}, a device that wakes past the cutoff judges it at once`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.clock.install({ time: CUTOFF - 90_000 })
      await open(page, funded(), '#/home')
      const card = page.getByTestId('home-status')
      await expect(card).toContainText('토스 앱에서 직접 냅니다')
      // Asleep: the time moves and no timer runs. On the phone, what is read again on the return never answers.
      await page.clock.pauseAt(CUTOFF - 60_500)
      await page.clock.setSystemTime(CUTOFF + 1_000)
      if (width === 390) await page.route('**/api/v1/**', () => {})
      await comeBack(page)
      await expect(card).toContainText(width === 390 ? '컷오프 지남' : '지금 내지 마세요')
      await expect(card).not.toContainText(PLACE)
    })
  }
})

test.describe('a read that never answers can be tried again (#191)', () => {
  for (const [name, width, hash] of [
    ['the wide plan', 1024, '#/rebalance'],
    ['the wide home', 1024, '#/home'],
    ['the phone home', 390, '#/home'],
  ] as const) {
    for (const when of ['first', 'later'] as const) {
      test(`${name}, on the ${when} read`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 })
        await page.clock.install({ time: CUTOFF - 3_600_000 })
        const gw = funded()
        await useGateway(page, gw)
        let dead = when === 'first'
        await page.route(`**${PLAN}`, (route) => (dead ? undefined : route.fallback()))
        await page.goto(`/${hash}`)
        const place = page.getByText(/토스 앱에서 (직접 )?냅니다/).filter({ visible: true }).first()
        if (when === 'later') {
          await expect(place).toBeVisible()
          dead = true
          await comeBack(page)
        } else await expect(page.getByTestId(hash === '#/home' ? 'home' : 'rebalance')).toBeVisible()
        await expect(place).toHaveCount(0)
        await expect(page.getByTestId('slow-retry'), 'not on every quick read').toHaveCount(0)
        await page.clock.fastForward(10_000)
        const retry = page.getByTestId('slow-retry')
        await expect(retry).toBeVisible()
        dead = false
        await retry.focus()
        await page.keyboard.press('Enter')
        await expect(place).toBeVisible()
        await expect(retry).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => document.activeElement !== document.body), 'the focus is not lost').toBe(true)
      })
    }
  }

  test('the check of the session', async ({ page }) => {
    await page.clock.install({ time: CUTOFF - 3_600_000 })
    const gw = funded()
    await useGateway(page, gw)
    let dead = true
    await page.route(`**${STATUS}`, (route) => (dead ? undefined : route.fallback()))
    await page.goto('/#/rebalance')
    await expect(page.getByText('로그인 상태를 확인하는 중입니다.')).toBeVisible()
    await page.clock.fastForward(10_000)
    dead = false
    await page.getByTestId('slow-retry').click()
    await expect(guide(page)).toBeVisible()
  })
})
