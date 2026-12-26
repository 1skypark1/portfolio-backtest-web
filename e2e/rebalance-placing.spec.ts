// The rebalance screen from 768 says to place a plan's orders only while they may be placed (#169), and a notification
// tapped over an open screen reads the status and the plan again (#170). Fake gateway (synthetic examples) only.

import type { Page } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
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
        const gw = funded()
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

  test('a plan that could not be read again is not shown as current', async ({ page }) => {
    const gw = funded()
    await open(page, gw)
    await expect(guide(page)).toBeVisible()
    gw.force.set(`GET ${PLAN}`, { status: 500 })
    await tapped(page)
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    await expect(page.getByTestId('plan')).toHaveCount(0)
    await expect(screen(page)).not.toContainText(PLACE)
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
