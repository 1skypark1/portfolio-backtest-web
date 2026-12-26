// The phone's home (#158): a quiet day, a day with orders, a short of dollars, a halt, old values, reading and not read.
// Fake gateway (synthetic examples) only.

import type { Page } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const PLAN = examples.plansCurrent.plan.planId as string
const NEXT_PLAN = '00000000000000000000000009'

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

/** The test id of the focused element, or of what holds it (a row, a card). */
const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-testid]:not(dialog):not([data-testid="app"])')?.getAttribute('data-testid') ?? document.activeElement?.tagName)

function quiet(): FakeGateway {
  const gw = freshGateway()
  gw.plan = JSON.parse(JSON.stringify(examples.plansNone))
  gw.status = { ...gw.status, targetPending: null }
  return gw
}

test('a quiet day: the total, one card that says nothing to do, the weights and the trend', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await expect(page.getByTestId('home-total')).toContainText('$')
  await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
  await expect(page.getByTestId('position-row')).toHaveCount(gw.account.positions.length)
  await expect(page.getByTestId('curve')).toBeVisible()
  await expect(page.getByTestId('leg-row')).toHaveCount(0)
  await page.getByRole('button', { name: '계획이 나오는 때 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('장이 열려 있는 동안 계획이 나옵니다')
})

test('a plan: the orders are on the card, and the sheet has the sums, the dollars and the steps', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.funded = true
  gw.plan.plan.dollars = { ...gw.plan.plan.dollars, shortUsd: '0.00' }
  await open(page, gw)
  const card = page.getByTestId('home-status')
  await expect(card.getByTestId('leg-row')).toHaveCount(gw.plan.plan.legs.length)
  await expect(card).toContainText('지정가 $10.00')
  await expect(card).toContainText('1주')
  await expect(card).toContainText('이 앱은 주문을 내지 않습니다')
  await expect(card).toContainText('마감(컷오프)')
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  const opener = page.getByTestId('plan-open')
  await opener.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByTestId('plan-sheet')
  await expect(sheet).toBeVisible()
  for (const text of ['매도 합계', '매수 합계', '수수료 추정', '쓸 수 있는 달러', '토스 앱에서 직접 내기']) await expect(sheet).toContainText(text)
  for (const name of ['변경 후 비중 설명', '낸 뒤에 일어나는 일 설명', '컷오프 설명', '건너뛰기 설명']) await expect(sheet.getByRole('button', { name, exact: true })).toBeVisible()
  expect(await overflowOffenders(page)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  expect(await focused(page)).toBe('plan-open')
})

test('short of dollars: every buy says so, and the sells-first way only when there is such a plan', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await expect(page.getByTestId('home-status')).toContainText('달러 부족')
  await expect(page.getByTestId('leg-unfunded')).toContainText('지금 내지 않음')
  await expect(page.getByTestId('plan-funding')).toContainText('환전하기')
  await expect(page.getByTestId('way-sells-only')).toBeVisible()
  gw.plan.plan.alternatives = []
  await page.reload()
  await expect(page.getByTestId('plan-funding')).toContainText('환전하기')
  await expect(page.getByTestId('way-sells-only')).toHaveCount(0)
})

test('an executing plan says so, shows what the gateway matched, and opens how it ends from the "?"', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.state = 'EXECUTING'
  gw.plan.plan.funded = true
  for (const leg of gw.plan.plan.legs) leg.match = 'matched'
  await open(page, gw)
  await expect(page.getByTestId('home-status')).toContainText('모든 다리가 묶였습니다.')
  await expect(page.getByTestId('leg-row').first()).toContainText('토스 앱 주문과 묶임')
  await page.getByTestId('plan-open').click()
  await expect(page.getByTestId('skip-button')).toHaveCount(0)
  await page.getByTestId('plan-sheet').getByRole('button', { name: '실행 중 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('그동안 새 계획은 나오지 않습니다')
})

test('skipping asks again, cancels back, and after skipping the focus is on the card', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').click()
  await expect.poll(() => focused(page)).toBe('skip-cancel')
  await page.getByTestId('skip-cancel').click()
  await expect.poll(() => focused(page)).toBe('skip-button')
  expect(callsTo(gw, 'POST', `/api/v1/plans/${PLAN}/skip`)).toHaveLength(0)
  await page.getByTestId('skip-button').click()
  gw.plan = { plan: { ...gw.plan.plan, state: 'SKIPPED' } }
  await page.getByTestId('skip-confirm').click()
  await expect(page.getByTestId('plan-sheet')).toBeHidden()
  await expect.poll(() => focused(page)).toBe('home-status')
  await expect(page.getByTestId('home-status')).toContainText('건너뜀')
  expect(callsTo(gw, 'POST', `/api/v1/plans/${PLAN}/skip`)).toHaveLength(1)
})

test('a skip refused because the plan changed does not leave the confirmation open on the new plan (#151)', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').click()
  gw.force.set(`POST /api/v1/plans/${PLAN}/skip`, { status: 409, body: { error: 'plan-not-open' } })
  gw.plan = { plan: { ...gw.plan.plan, planId: NEXT_PLAN } }
  await page.getByTestId('skip-confirm').click()
  await expect(page.getByTestId('skip-error')).toContainText('열려 있지 않')
  await expect(page.getByTestId('skip-confirm')).toHaveCount(0)
  await expect(page.getByTestId('skip-button')).toBeVisible()
  expect(callsTo(gw, 'POST', `/api/v1/plans/${NEXT_PLAN}/skip`)).toHaveLength(0)
  // Closing drops the message and any confirmation.
  await page.keyboard.press('Escape')
  await page.getByTestId('plan-open').click()
  await expect(page.getByTestId('skip-error')).toHaveCount(0)
})

test('a halt: inverted, not red, with who, when, the codes and when the values were read', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await open(page, gw)
  const card = page.getByTestId('home-status')
  await expect(card).toContainText('주문 정지됨')
  await expect(card).toContainText('정지한 쪽: 폰')
  await expect(card).toContainText('OWNER_HALT')
  await expect(card).toContainText('참고용')
  await expect(page.getByTestId('home-asof')).toContainText('마지막으로 읽은 값')
  const colors = await page.locator('.phome__head').evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()])
  expect(colors[0]).toBe('rgb(18, 23, 27)')
  await page.getByTestId('plan-open').click()
  await expect(page.getByTestId('skip-button')).toHaveCount(0)
})

test('old values say when they were read', async ({ page }) => {
  const gw = quiet()
  gw.account = { ...gw.account, stale: true }
  await open(page, gw)
  await expect(page.getByTestId('home-status')).toContainText('데이터가 오래됨')
  await expect(page.getByTestId('home-asof')).toContainText('마지막으로 읽은 값')
})

test('while reading it does not say nothing to do, and a failed read can be tried again', async ({ page }) => {
  const gw = quiet()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  gw.force.set('GET /api/v1/account', { status: 500 })
  await useGateway(page, gw)
  await page.route('**/api/v1/plans/current', async (route) => {
    await held
    await route.fallback()
  })
  await page.goto('/')
  await expect(page.getByTestId('home-status')).toContainText('확인하는 중')
  await expect(page.getByTestId('home-status')).not.toContainText('할 일 없음')
  await expect(page.getByTestId('gateway-error')).toBeVisible()
  release()
  await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
  gw.force.clear()
  await page.getByTestId('retry').click()
  await expect(page.getByTestId('home-total')).toBeVisible()
})

test('a position opens its holding and target, and closing gives the focus back', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  const row = page.getByTestId('position-row').first().getByRole('button')
  await row.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByTestId('position-sheet')
  for (const text of ['보유', '평가액', '현재가', '목표']) await expect(sheet).toContainText(text)
  await sheet.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(sheet).toBeHidden()
  await expect(row).toBeFocused()
})

test('the trend reads a date and an amount under the finger and from the keys, and is never called a return', async ({ page }) => {
  const gw = quiet()
  gw.account.curve = [
    { date: '2000-01-03', totalUsd: '100.00' },
    { date: '2000-01-04', totalUsd: '150.00' },
    { date: '2000-01-05', totalUsd: '120.00' },
  ]
  await open(page, gw)
  const scrub = page.getByTestId('curve-scrub')
  await scrub.scrollIntoViewIfNeeded()
  const box = (await scrub.boundingBox())!
  await page.mouse.click(box.x + 1, box.y + box.height / 2)
  await expect(page.getByTestId('curve-reading')).toHaveText('2000-01-03 · $100.00')
  await scrub.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('curve-reading')).toHaveText('2000-01-04 · $150.00')
  await expect(page.getByTestId('home')).not.toContainText('수익')
})

for (const width of [320, 390, 402]) {
  test(`the home does not overflow sideways and every press area is 44px at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    setHalted(gw)
    gw.account = { ...gw.account, stale: true, totalUsd: '123456789012.34' }
    await open(page, gw)
    await expect(page.getByTestId('curve')).toBeVisible()
    expect(await overflowOffenders(page)).toEqual([])
    const small = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.acct button:not(.tip__btn), .acct [role=slider]')]
          .filter((el) => el.getBoundingClientRect().width > 0 && !el.closest('dialog:not([open])'))
          .filter((el) => el.getBoundingClientRect().height < 43.5 || el.getBoundingClientRect().width < 43.5)
          .map((el) => el.textContent),
      )
    expect(await small()).toEqual([])
    await page.getByTestId('plan-open').click()
    await expect(page.getByTestId('plan-sheet')).toBeVisible()
    expect(await overflowOffenders(page), 'plan sheet').toEqual([])
    expect(await small(), 'plan sheet').toEqual([])
  })
}
