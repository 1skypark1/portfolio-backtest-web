// The phone's home stops saying to place a plan's orders once its cutoff has passed: after it, an order is bound to no
// plan (docs/CONTRACT.md §8.10). Fake gateway (synthetic examples) only.

import type { Page } from '@playwright/test'
import { freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

/** The example plan's cutoff: 05:50 on 4 January in Korea. */
const CUTOFF = Date.parse('2000-01-03T20:50:00.000Z')
const PLACE = '토스 앱에서 직접 냅니다.'

const card = (page: Page) => page.getByTestId('home-status')
const sheet = (page: Page) => page.getByTestId('plan-sheet')

function plan(funded: boolean, cutoffAt?: string): FakeGateway {
  const gw = freshGateway()
  gw.plan.plan.funded = funded
  if (cutoffAt !== undefined) gw.plan.plan.cutoffAt = cutoffAt
  return gw
}

async function open(page: Page, gw: FakeGateway): Promise<void> {
  await useGateway(page, gw)
  await page.goto('/')
  await expect(card(page).getByTestId('leg-row').first()).toBeVisible()
}

/** Nothing on the card or in the sheet says to place the orders, and both say the time has passed. */
async function saysPassed(page: Page): Promise<void> {
  await expect(card(page)).toContainText('컷오프 지남')
  await expect(card(page)).not.toContainText('까지')
  await expect(card(page)).not.toContainText(PLACE)
  await expect(card(page).getByTestId('plan-funding')).toHaveCount(0)
  await page.getByTestId('plan-open').click()
  await expect(sheet(page).getByTestId('plan-reference')).toContainText('지금 내지 마세요')
  await expect(sheet(page).getByTestId('manual-guide')).toHaveCount(0)
  await expect(sheet(page).getByTestId('plan-ways')).toHaveCount(0)
  // Skipping stays: the gateway judges that.
  await expect(sheet(page).getByTestId('skip-button')).toBeVisible()
}

for (const funded of [true, false]) {
  const kind = funded ? 'a funded plan' : 'a plan short of dollars'

  test(`a minute before the cutoff ${kind} says what to do by when`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(CUTOFF - 60_000))
    await open(page, plan(funded))
    await expect(card(page)).toContainText('오늘 05:50까지')
    await expect(card(page)).toContainText(PLACE)
    await expect(card(page)).not.toContainText('컷오프 지남')
    await expect(card(page).getByTestId('plan-funding')).toHaveCount(funded ? 0 : 1)
    await page.getByTestId('plan-open').click()
    await expect(sheet(page).getByTestId('manual-guide')).toBeVisible()
    await expect(sheet(page).getByTestId('plan-ways')).toHaveCount(funded ? 0 : 1)
  })

  for (const [when, late] of [['at', 0], ['a minute after', 60_000]] as const) {
    test(`${when} the cutoff ${kind} says it has passed and nothing about placing it`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(CUTOFF + late))
      await open(page, plan(funded))
      await expect(card(page)).toContainText('컷오프 지남 · 오늘 05:50')
      await saysPassed(page)
    })
  }
}

test('a cutoff that cannot be read counts as passed', async ({ page }) => {
  await page.clock.setFixedTime(new Date(CUTOFF - 3_600_000))
  await open(page, plan(true, 'unreadable'))
  await saysPassed(page)
})

test('a sheet left open over the cutoff takes the steps away and keeps the focus in it', async ({ page }) => {
  await page.clock.install({ time: CUTOFF - 90_000 })
  await open(page, plan(true))
  await page.getByTestId('plan-open').click()
  const guide = sheet(page).getByTestId('manual-guide')
  await expect(guide).toBeVisible()
  const help = guide.getByRole('button', { name: '컷오프 설명' })
  await help.focus()
  await expect(help).toBeFocused()

  // The next whole minute after the cutoff, and not a minute later than that.
  await page.clock.fastForward(91_000)
  await expect(guide).toHaveCount(0)
  await expect(sheet(page).getByTestId('plan-reference')).toContainText('지금 내지 마세요')
  await expect(sheet(page).locator('.settings__close')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(card(page)).toContainText('컷오프 지남')
  await expect(card(page)).not.toContainText(PLACE)
})
