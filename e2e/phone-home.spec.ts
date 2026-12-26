// The phone's home (#158): a quiet day, a day with orders, a short of dollars, a halt, old values, reading and not read.
// Fake gateway (synthetic examples) only.

import type { Page } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway, withSell } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { faintText } from './contrast'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

// The example plan's cutoff is 05:50 on 4 January 2000 in Korea: these days stand before it (e2e/phone-cutoff.spec.ts is
// about what happens after). A test that is about another time sets its own.
test.beforeEach(({ page }) => page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z')))

const PLAN = examples.plansCurrent.plan.planId as string
const NEXT_PLAN = '00000000000000000000000009'

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

/** The test id of the focused element, or of what holds it (a row, a card). */
const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-testid]:not(dialog):not([data-testid="app"])')?.getAttribute('data-testid') ?? document.activeElement?.tagName)

/** A halt folds the plan from before it away (#184). */
const unfold = (page: Page) => page.getByTestId('halt-plan-toggle').click()

function quiet(): FakeGateway {
  const gw = freshGateway()
  gw.plan = JSON.parse(JSON.stringify(examples.plansNone))
  gw.status = { ...gw.status, targetPending: null }
  return gw
}
/** The halted day with a sell beside a funded buy, so that both side colours are on the card. */
function haltedWithBothSides(): FakeGateway {
  const gw = freshGateway()
  setHalted(gw)
  gw.plan.plan.funded = true
  gw.plan.plan.legs = [{ ...gw.plan.plan.legs[0], legNo: 1, symbol: 'BBB', side: 'SELL' }, { ...gw.plan.plan.legs[0], legNo: 2 }]
  return gw
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the halted card and its "?" can be read, in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await open(page, haltedWithBothSides())
    const card = page.getByTestId('home-status')
    await unfold(page)
    await expect(card.getByTestId('leg-row')).toHaveCount(2)
    expect(await faintText(page, '[data-testid="home-status"]')).toEqual([])

    await card.getByRole('button', { name: '정지 사유 코드 설명' }).click()
    const box = card.getByRole('dialog', { name: '정지 사유 코드' })
    expect(await faintText(page, '.tip__pop')).toEqual([])
    // The ring round 닫기 is seen against the box it stands on.
    const close = box.getByRole('button', { name: '닫기' })
    await close.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    const [ring, ground] = await close.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(el.closest('.tip__pop')!).backgroundColor])
    expect(ring).not.toBe(ground)
  })
}

/** The deadline as the card writes it: today, tomorrow or a date in Korea. */
const DEADLINE = /(오늘|내일|\d+월 \d+일) \d\d:\d\d까지/

test('a quiet day: the total, one card that says nothing to do, the weights and the trend', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  // Whole dollars and won, and one decimal of a weight; the sheets keep the exact values.
  await expect(page.getByTestId('home-total').locator('.pbig__value')).toHaveText(/^\$[\d,]+$/)
  await expect(page.getByTestId('home-total-open')).toHaveText(/^₩[\d,]+, 환율과 현금 보기$/)
  await expect(page.getByTestId('position-row').first().locator('.phome__pct')).toHaveText(/^\d+\.\d%/)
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
  await expect(card.getByTestId('home-no-orders-note')).toHaveText('이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다.')
  await expect(card).toContainText(DEADLINE)
  await expect(card).not.toContainText('한국 시간')
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  const opener = page.getByTestId('plan-open')
  await opener.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByTestId('plan-sheet')
  await expect(sheet).toBeVisible()
  for (const text of ['매도 합계', '매수 합계', '수수료 추정', '쓸 수 있는 달러', '토스 앱에서 직접 내기', '주문 방식:', '(한국 시간)']) await expect(sheet).toContainText(text)
  for (const name of ['변경 후 비중 설명', '낸 뒤에 일어나는 일 설명', '컷오프 설명', '건너뛰기 설명']) await expect(sheet.getByRole('button', { name, exact: true })).toBeVisible()
  expect(await overflowOffenders(page)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  expect(await focused(page)).toBe('plan-open')
})

test('the sheet behind the total has the won amount, the rate, the cash and the time, and closes back to its button', async ({ page }) => {
  await open(page, quiet())
  const opener = page.getByTestId('home-total-open')
  await opener.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByTestId('total-sheet')
  for (const text of ['원화', '환율', '현금(달러)', '(한국 시간)']) await expect(sheet).toContainText(text)
  expect(await overflowOffenders(page)).toEqual([])
  await sheet.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(sheet).toBeHidden()
  expect(await focused(page)).toBe('home-total-open')
})

test('short of dollars: every buy says so, and the sells-first way only when there is such a plan', async ({ page }) => {
  const gw = withSell()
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

test('a halt: a red card, with who, when, the codes and when the values were read', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await open(page, gw)
  const card = page.getByTestId('home-status')
  await expect(card).toContainText('주문 정지됨')
  await expect(card).toContainText('정지한 쪽: 폰')
  await expect(card).toContainText('폰이나 Mac에서 정지함')
  await expect(card).not.toContainText('OWNER_HALT')
  // The plan from before the halt is folded away, and says what it is once opened.
  await expect(card.getByTestId('leg-row')).toHaveCount(0)
  const toggle = page.getByTestId('halt-plan-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toBeFocused()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(card).toContainText('참고용')
  await expect(card.getByTestId('leg-row').first()).toBeVisible()
  await expect(card).not.toContainText('냅니다')
  await page.keyboard.press('Enter')
  await expect(toggle).toBeFocused()
  await expect(card.getByTestId('leg-row')).toHaveCount(0)
  await card.getByRole('button', { name: '정지 사유 코드 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('OWNER_HALT')
  await page.keyboard.press('Escape')
  await expect(card.getByRole('button', { name: '정지 사유 코드 설명' })).toBeFocused()
  await expect(page.getByTestId('home-asof')).toContainText('마지막으로 읽은 값')
  // The danger wash, the title in the danger red, and the words beside the colour.
  await expect(card).toHaveCSS('background-color', 'rgb(255, 236, 235)')
  await expect(card.locator('.phome__title')).toHaveCSS('color', 'rgb(201, 0, 20)')
  await unfold(page)
  await page.getByTestId('plan-open').click()
  await expect(page.getByTestId('skip-button')).toHaveCount(0)
  // Closing gives the focus back to what opened the sheet, inside the unfolded part.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plan-open')).toBeFocused()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a halted card stays readable with a short of dollars and a failed read, in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    const gw = freshGateway()
    setHalted(gw)
    await open(page, gw)
    await unfold(page)
    await expect(page.getByTestId('leg-unfunded')).toBeVisible()
    for (const path of ['status', 'account', 'plans/current']) gw.force.set(`GET /api/v1/${path}`, { status: 500 })
    await comeBack(page)
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    expect(await faintText(page, '[data-testid="home-status"]')).toEqual([])
  })
}

test('the total says when it was read, short, beside the won', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z')) // 01-04 01:00 in Korea
  const gw = quiet()
  gw.account = { ...gw.account, asOf: '2000-01-03T15:30:00.000Z' }
  await open(page, gw)
  const asOf = page.getByTestId('home-asof')
  await expect(asOf).toBeVisible()
  await expect(asOf).toHaveText('00:30 기준 (한국 시간)')
  const [won, when] = [(await page.getByTestId('home-total-open').boundingBox())!, (await asOf.boundingBox())!]
  expect(Math.abs(won.y + won.height / 2 - (when.y + when.height / 2)), 'on the won amount line').toBeLessThan(8)
  await page.clock.setFixedTime(new Date('2000-01-04T16:00:00.000Z'))
  await page.reload()
  await expect(asOf).toHaveText('1월 4일 00:30 기준 (한국 시간)')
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
  // With no account read, nothing says that all is well.
  await expect(page.getByTestId('home-status')).toContainText('지금 낼 계획 없음')
  await expect(page.getByTestId('home-status')).not.toContainText('할 일 없음')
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
  // Three short Korean dates stand under the trend and three or more amounts beside it, without a press; a reading keeps
  // the whole date.
  await expect(page.getByTestId('curve').locator('figcaption span')).toHaveText(['1월 3일', '1월 4일', '1월 5일'])
  const amounts = page.getByTestId('curve').locator('.trend__values span')
  expect(await amounts.count()).toBeGreaterThanOrEqual(3)
  for (const amount of await amounts.allTextContents()) expect(amount).toMatch(/^\$\d+(\.\d+)?K?$/)
  await expect(page.getByTestId('home-trend').locator('xpath=preceding-sibling::div[1]')).toContainText('입출금 포함')
  await expect(page.getByTestId('curve-reading')).toHaveText('2000-01-03 · $100.00')
  await scrub.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('curve-reading')).toHaveText('2000-01-04 · $150.00')
  await expect(page.getByTestId('home')).not.toContainText('수익')
})

for (const [size, shown] of [['100%', 3], ['200%', 2]] as const) {
  test(`the dates under the trend are those there is room for at 320 with ${size} text`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    const gw = quiet()
    gw.account.curve = [
      { date: '1999-06-20', totalUsd: '12000.00' },
      { date: '1999-09-28', totalUsd: '12500.00' },
      { date: '2000-01-05', totalUsd: '13250.00' },
    ]
    await open(page, gw)
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    const words = page.getByTestId('curve').locator('figcaption span')
    // Seen words, so that one hidden by mistake is not counted. The ends always stay.
    await expect.poll(() => words.evaluateAll((all) => all.filter((el) => getComputedStyle(el).visibility === 'visible').map((el) => el.textContent))).toEqual(shown === 3 ? ['1999.06', '1999.09', '2000.01'] : ['1999.06', '2000.01'])
    // None of them runs off the side.
    for (const word of await words.filter({ visible: true }).all()) expect(await word.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(320)
    await expect(page.getByTestId('curve').locator('.trend__values span').filter({ hasText: /^\$12\.5K$/ })).toHaveCount(1)
  })
}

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
    await unfold(page)
    expect(await overflowOffenders(page), 'unfolded plan').toEqual([])
    expect(await small(), 'unfolded plan').toEqual([])
    await page.getByTestId('plan-open').click()
    await expect(page.getByTestId('plan-sheet')).toBeVisible()
    expect(await overflowOffenders(page), 'plan sheet').toEqual([])
    expect(await small(), 'plan sheet').toEqual([])
  })
}

/** The app coming back to the front, as iOS reports it. */
const comeBack = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
const accountReads = (gw: FakeGateway) => callsTo(gw, 'GET', '/api/v1/account').length

/** Holds the answers of one path until released. */
async function hold(page: Page, path: string): Promise<() => void> {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**${path}`, async (route) => {
    await held
    await route.fallback()
  })
  return release
}

test('the notification moving an open app from the home to the rebalance address reads the plan again', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
  gw.plan = freshGateway().plan
  await page.evaluate(() => void (window.location.hash = '#/rebalance'))
  await expect(page.getByTestId('leg-row').first()).toBeVisible()
  await expect(page.getByTestId('home-status')).not.toContainText('할 일 없음')
})

test('the same notification tapped again on the rebalance address shows the new plan, through the service worker', async ({ page, context }) => {
  const gw = quiet()
  await open(page, gw, '#/rebalance')
  await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
  })
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  gw.plan = freshGateway().plan
  await worker.evaluate(() => {
    // A made-up click (headless Chromium shows no notification): the app's own handler runs on the real window client.
    // The focus is refused without a real tap, so nothing navigates and only the word to the window arrives.
    const event = new Event('notificationclick')
    Object.assign(event, { notification: { data: { path: '/#/rebalance' }, close: () => {} }, waitUntil: () => {} })
    ;(self as unknown as EventTarget).dispatchEvent(event)
  })
  await expect(page.getByTestId('leg-row').first()).toBeVisible()
})

test('coming back to the front reads the status, the account and the plan again, keeping what is shown until then', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await expect(page.getByTestId('home-total')).toBeVisible()
  const before = await page.getByTestId('home-total').innerText()
  gw.account = { ...gw.account, totalUsd: '4321.00' }
  gw.plan = freshGateway().plan
  setHalted(gw)
  const release = await hold(page, '/api/v1/account')
  await comeBack(page)
  await expect(page.getByTestId('home-asof')).toContainText('다시 읽는 중')
  await expect(page.getByTestId('home-total')).toContainText(before.split('\n')[1]!)
  release()
  await expect(page.getByTestId('home-total')).toContainText('$4,321')
  await expect(page.getByTestId('home-status')).toContainText('주문 정지됨')
  await unfold(page)
  await expect(page.getByTestId('leg-row').first()).toBeVisible()
})

test('a late old answer does not cover a newer one', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await expect(page.getByTestId('home-total')).toBeVisible()
  const old = JSON.stringify({ ...gw.account, totalUsd: '1111.00' })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let first = true
  await page.route('**/api/v1/account', async (route) => {
    if (!first) return route.fallback()
    first = false
    await held
    await route.fulfill({ contentType: 'application/json', body: old }).catch(() => {})
  })
  await comeBack(page)
  await expect.poll(() => first).toBe(false)
  gw.account = { ...gw.account, totalUsd: '2222.00' }
  await comeBack(page)
  await expect(page.getByTestId('home-total')).toContainText('$2,222')
  release()
  await page.waitForTimeout(200)
  await expect(page.getByTestId('home-total')).toContainText('$2,222')
})

test('a failed reread does not pass old values off as new, and trying again gives the focus to the card', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
  for (const path of ['status', 'account', 'plans/current']) gw.force.set(`GET /api/v1/${path}`, { status: 500 })
  await comeBack(page)
  await expect(page.getByTestId('home-unread')).toContainText('다시 읽지 못했습니다')
  await expect(page.getByTestId('home-asof')).toContainText('마지막으로 읽은 값')
  await expect(page.getByTestId('home-total')).toBeVisible()
  await expect(page.getByTestId('home-status')).not.toContainText('할 일 없음')
  gw.force.clear()
  await page.getByTestId('retry').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('home-unread')).toHaveCount(0)
  await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
  await expect.poll(() => focused(page)).toBe('home-status')
})

test('a failed reread of an open plan stops saying to place it or to skip it, and the sheet and the focus stay', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.funded = true
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  const sheet = page.getByTestId('plan-sheet')
  await expect(sheet.getByTestId('manual-guide')).toBeVisible()
  await page.getByTestId('skip-button').focus()
  for (const path of ['status', 'account', 'plans/current']) gw.force.set(`GET /api/v1/${path}`, { status: 500 })
  await comeBack(page)
  await expect(sheet).toContainText('다시 읽지 못했습니다')
  await expect(sheet.getByTestId('manual-guide')).toHaveCount(0)
  await expect(page.getByTestId('skip-button')).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: '닫기', exact: true })).toBeFocused()
  await expect(page.getByTestId('home-status')).not.toContainText('토스 앱에서 직접 냅니다')
  await expect(page.getByTestId('home-status')).not.toContainText('낼 수 있습니다')
})

test('while the plan is read again, the sheet holds back the ways out as the card does', async ({ page }) => {
  const gw = withSell()
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  const ways = page.getByTestId('plan-ways')
  await expect(ways.getByText('환전하기.')).toBeVisible()
  const release = await hold(page, '/api/v1/plans/current')
  await comeBack(page)
  await expect(page.getByTestId('plan-reference')).toContainText('다시 읽는 중')
  await expect(ways.getByText('환전하기.')).toBeHidden()
  await expect(ways.getByText('매도만 먼저.')).toBeHidden()
  await expect(ways, 'what is short is a fact and stays').toContainText('부족한 달러')
  await expect(ways.getByText(/부족한 달러/)).toBeVisible()
  release()
  await expect(ways.getByText('환전하기.')).toBeVisible()
})

test('a reread leaves the open sheet and what was being typed alone (F66)', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await page.getByTestId('phone-menu-open').click()
  await page.getByTestId('phone-menu-contribution').getByRole('button').click()
  const input = page.getByTestId('contribution-usd')
  await input.click()
  await page.keyboard.type('12')
  const before = accountReads(gw)
  await comeBack(page)
  await expect.poll(() => accountReads(gw)).toBeGreaterThan(before)
  gw.force.set('GET /api/v1/status', { status: 500 })
  await comeBack(page)
  await expect(page.getByTestId('home-unread')).toBeAttached()
  await page.keyboard.type('3')
  await expect(input).toHaveValue('123')
  await expect(input).toBeFocused()
})

test('a plan that is gone after a reread leaves its sheet open, with the focus inside', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').focus()
  gw.plan = JSON.parse(JSON.stringify(examples.plansNone))
  await comeBack(page)
  const sheet = page.getByTestId('plan-sheet')
  await expect(sheet).toContainText('지금은 계획이 없습니다')
  await expect(sheet.getByRole('button', { name: '닫기', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sheet).toBeHidden()
  await expect.poll(() => focused(page)).toBe('home-status')
})

test('during a halt the sheet says first that it is for reference, and nothing says to place it', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw)
  await open(page, gw)
  await expect(page.getByTestId('home-status')).not.toContainText('토스 앱에서 직접 냅니다')
  await expect(page.getByTestId('home-status')).toContainText('이 앱은 주문을 내지 않습니다')
  await expect(page.getByTestId('plan-funding')).toHaveCount(0)
  await unfold(page)
  await page.getByTestId('plan-open').click()
  const sheet = page.getByTestId('plan-sheet')
  await expect(sheet.locator('.phome__plan > :first-child')).toContainText('참고용')
  await expect(sheet.locator('.phome__plan > :first-child')).toContainText('정지 중')
  await expect(sheet.getByTestId('manual-guide')).toHaveCount(0)
  await expect(sheet).not.toContainText('토스 앱에서 냅니다')
})

for (const state of ['EXECUTING', 'DONE', 'SKIPPED', 'EXPIRED']) {
  test(`a ${state} plan does not say to place it`, async ({ page }) => {
    const gw = freshGateway()
    gw.plan.plan.state = state
    await open(page, gw)
    await expect(page.getByTestId('home-status')).not.toContainText('토스 앱에서 직접')
    await expect(page.getByTestId('plan-funding')).toHaveCount(0)
    await page.getByTestId('plan-open').click()
    const sheet = page.getByTestId('plan-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByTestId('manual-guide')).toHaveCount(0)
    await expect(sheet).not.toContainText('토스 앱에서 냅니다')
  })
}

test('the sheet has the expected amount of each order, and the card does not', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await expect(page.getByTestId('home-status')).not.toContainText('예상 금액')
  await page.getByTestId('plan-open').click()
  const amounts = page.getByTestId('plan-sheet').getByTestId('plan-amounts')
  await expect(amounts).toContainText('예상 금액')
  await expect(amounts.getByRole('listitem')).toHaveCount(gw.plan.plan.legs.length)
  await expect(amounts).toContainText(`$${gw.plan.plan.legs[0].estNotionalUsd}`)
})

test('a skip that fails after the sheet was closed is still said', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const release = await hold(page, '/skip')
  gw.force.set(`POST /api/v1/plans/${PLAN}/skip`, { status: 500 })
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').click()
  await page.getByTestId('skip-confirm').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plan-sheet')).toBeHidden()
  await expect.poll(() => focused(page)).toBe('plan-open')
  release()
  await expect(page.getByTestId('home-status').getByTestId('skip-error')).toContainText('건너뛰지 못했습니다')
  expect(await focused(page)).toBe('plan-open')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('plan-sheet').getByTestId('skip-error')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('skip-error')).toHaveCount(0)
})

for (const [name, change] of [
  ['halted', (gw: FakeGateway) => setHalted(gw)],
  ['old', (gw: FakeGateway) => void (gw.account = { ...gw.account, stale: true })],
] as const) {
  test(`a position of ${name} values says when they were read`, async ({ page }) => {
    const gw = quiet()
    change(gw)
    await open(page, gw)
    await page.getByTestId('position-row').first().getByRole('button').click()
    await expect(page.getByTestId('position-sheet')).toContainText('마지막으로 읽은 값')
  })
}

test('a holding that is gone after a reread: its sheet says so, and closing puts the focus on the card', async ({ page }) => {
  const gw = quiet()
  await open(page, gw)
  await page.getByTestId('position-row').first().getByRole('button').click()
  gw.account = { ...gw.account, positions: gw.account.positions.slice(1) }
  await comeBack(page)
  const sheet = page.getByTestId('position-sheet')
  await expect(sheet).toContainText('이제 보유 목록에 없습니다')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect.poll(() => focused(page)).toBe('home-status')
})

test('a focused row or notice that a reread removes hands the focus to the card', async ({ page }) => {
  const gw = quiet()
  gw.status = { ...gw.status, targetPending: freshGateway().status.targetPending }
  await open(page, gw)
  await page.getByTestId('home-target-pending').focus()
  gw.status = { ...gw.status, targetPending: null }
  await comeBack(page)
  await expect(page.getByTestId('home-target-pending')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('home-status')
  await page.getByTestId('position-row').first().getByRole('button').focus()
  gw.account = { ...gw.account, positions: gw.account.positions.slice(1) }
  await comeBack(page)
  await expect.poll(() => focused(page)).toBe('home-status')
})

test('a first open that cannot reach the gateway moves no focus', async ({ page }) => {
  const gw = quiet()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await open(page, gw)
  await expect(page.getByTestId('gateway-error')).toBeVisible()
  await page.waitForTimeout(100)
  expect(await focused(page)).toBe('BODY')
  gw.force.clear()
  await page.getByTestId('retry').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('home-total')).toBeVisible()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
})

/** The word the service worker sends an open window when a notification is tapped. */
const tapped = (page: Page) => page.evaluate(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { pbl: 'notification' } })))
const statusReads = (gw: FakeGateway) => callsTo(gw, 'GET', '/api/v1/status').length

for (const [name, wake] of [
  ['coming back to the front', comeBack],
  ['a tapped notification', tapped],
] as const) {
  test(`${name} reads again from the connection error screen`, async ({ page }) => {
    const gw = quiet()
    gw.force.set('GET /api/v1/status', { status: 500 })
    await open(page, gw)
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    gw.force.clear()
    await wake(page)
    await expect(page.getByTestId('home-total')).toBeVisible()
    expect(await focused(page), 'nothing had the focus').toBe('BODY')
  })
}

test('a return that still fails leaves the focus where it was on the error screen', async ({ page }) => {
  const gw = quiet()
  gw.force.set('GET /api/v1/status', { status: 500 })
  await open(page, gw)
  await expect(page.getByTestId('gateway-error')).toBeVisible()
  let before = statusReads(gw)
  await comeBack(page)
  await expect.poll(() => statusReads(gw)).toBeGreaterThan(before)
  await expect(page.getByTestId('gateway-error')).toBeVisible()
  await page.waitForTimeout(100)
  expect(await focused(page)).toBe('BODY')
  await page.getByTestId('retry').focus()
  before = statusReads(gw)
  await comeBack(page)
  await expect.poll(() => statusReads(gw)).toBeGreaterThan(before)
  await expect.poll(() => focused(page)).toBe('retry')
})

test('the login screen is not asked again on a return', async ({ page }) => {
  const gw = quiet()
  gw.session = false
  await open(page, gw)
  await expect(page.getByTestId('login')).toBeVisible()
  const before = statusReads(gw)
  await comeBack(page)
  await tapped(page)
  await page.waitForTimeout(200)
  expect(statusReads(gw)).toBe(before)
})

const PLACE = '토스 앱에서 직접 냅니다'

for (const path of ['/api/v1/status', '/api/v1/plans/current']) {
  for (const funded of [true, false]) {
    test(`while ${path} of a ${funded ? 'funded' : 'short'} plan is read again, even for ever, nothing says to place it`, async ({ page }) => {
      const gw = withSell()
      gw.plan.plan.funded = funded
      await open(page, gw)
      const card = page.getByTestId('home-status')
      await expect(card.getByTestId('leg-row').first()).toBeVisible()
      const height = () => card.evaluate((el) => el.getBoundingClientRect().height)
      const before = await height()
      await hold(page, path)
      await comeBack(page)
      await expect(card).toContainText('다시 읽는 중')
      await expect(card.getByText(PLACE)).toBeHidden()
      await expect(card).not.toContainText('까지 낼 수 있습니다')
      await expect(card.getByText('환전하기')).toBeHidden()
      if (!funded) await expect(card.locator('.phome__title'), 'what is short is a fact and stays').toHaveText(/^달러 \$[\d.,]+ 부족$/)
      await expect(card.getByTestId('leg-row')).toHaveCount(gw.plan.plan.legs.length)
      await expect(card).toContainText(DEADLINE)
      await expect(page.getByTestId('home-asof')).toContainText('기준')
      expect(Math.abs((await height()) - before), 'no big jump').toBeLessThan(30)
      await page.getByTestId('plan-open').click()
      const sheet = page.getByTestId('plan-sheet')
      await expect(sheet).toContainText('읽기 전에는 내지 마세요')
      await expect(sheet.locator('.acct-steps')).toBeHidden()
      await expect(sheet.getByText(PLACE)).toBeHidden()
    })
  }
}

test('a reread that ends brings the words back, and a focused "?" among them keeps the focus', async ({ page }) => {
  const gw = freshGateway()
  gw.plan.plan.funded = true
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  const sheet = page.getByTestId('plan-sheet')
  const mark = sheet.getByRole('button', { name: '컷오프 설명' })
  await mark.focus()
  const release = await hold(page, '/api/v1/plans/current')
  await comeBack(page)
  await expect(sheet.locator('.acct-steps')).toBeHidden()
  release()
  await expect(sheet.locator('.acct-steps')).toBeVisible()
  await expect(page.getByTestId('home-status').getByText(PLACE)).toBeVisible()
  await expect(mark).toBeFocused()
})

/** A skip whose failure arrives after its sheet was closed. */
async function failClosed(page: Page, gw: FakeGateway, answer: { status: number; body?: unknown }, meanwhile: () => void = () => {}): Promise<void> {
  const release = await hold(page, '/skip')
  gw.force.set(`POST /api/v1/plans/${PLAN}/skip`, answer)
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').click()
  await page.getByTestId('skip-confirm').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plan-sheet')).toBeHidden()
  meanwhile()
  release()
}

const skipError = (page: Page) => page.getByTestId('home-status').getByTestId('skip-error')

/** A return that has been answered. */
async function reread(page: Page, gw: FakeGateway): Promise<void> {
  const before = accountReads(gw)
  await comeBack(page)
  await expect.poll(() => accountReads(gw)).toBeGreaterThan(before)
  await expect(page.getByTestId('home-asof')).not.toContainText('다시 읽는 중')
}

test('a late skip failure stays with its plan while that plan is open', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await failClosed(page, gw, { status: 500 })
  await expect(skipError(page)).toBeVisible()
  await reread(page, gw)
  await reread(page, gw)
  await expect(skipError(page)).toBeVisible()
})

test('a skip failure that arrives before the sheet reports its close is not dropped by that report', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await failClosed(page, gw, { status: 500 })
  await expect(skipError(page)).toBeVisible()
  // The dialog reports its close in a later task: on a slow machine, after the answer.
  await page.getByTestId('plan-sheet').evaluate((dialog) => void dialog.dispatchEvent(new Event('close')))
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(skipError(page)).toBeVisible()
})

for (const [name, next] of [
  ['gone', () => JSON.parse(JSON.stringify(examples.plansNone))],
  ['replaced', () => ({ plan: { ...freshGateway().plan.plan, planId: NEXT_PLAN } })],
] as const) {
  test(`a late skip failure is said once when its plan is ${name}, and dropped by the next read`, async ({ page }) => {
    const gw = freshGateway()
    await open(page, gw)
    await failClosed(page, gw, { status: 409, body: { error: 'plan-not-open' } }, () => void (gw.plan = next()))
    await expect(skipError(page)).toContainText('열려 있지 않')
    if (name === 'gone') await expect(page.getByTestId('plan-open')).toHaveCount(0)
    await expect(page.getByTestId('home-asof')).not.toContainText('다시 읽는 중')
    await expect(skipError(page)).toBeVisible()
    await reread(page, gw)
    await expect(skipError(page)).toHaveCount(0)
  })
}

test('a skip refused in an open sheet whose plan is gone is still said there', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').click()
  gw.force.set(`POST /api/v1/plans/${PLAN}/skip`, { status: 409, body: { error: 'plan-not-open' } })
  gw.plan = JSON.parse(JSON.stringify(examples.plansNone))
  await page.getByTestId('skip-confirm').click()
  const sheet = page.getByTestId('plan-sheet')
  await expect(sheet).toContainText('지금은 계획이 없습니다')
  await expect(sheet.getByTestId('skip-error')).toContainText('열려 있지 않')
  await expect(sheet.getByRole('button', { name: '닫기', exact: true })).toBeFocused()
})

test('a read that never answers does not hold the words back once a newer one has', async ({ page }) => {
  const gw = withSell()
  await open(page, gw)
  const place = page.getByTestId('home-status').getByText(PLACE)
  await expect(place).toBeVisible()
  let first = true
  for (const path of ['status', 'plans/current']) {
    let once = true
    await page.route(`**/api/v1/${path}`, async (route) => {
      if (!once) return route.fallback()
      once = first = false
    })
  }
  await comeBack(page)
  await expect(place).toBeHidden()
  expect(first).toBe(false)
  await comeBack(page)
  await expect(place).toBeVisible()
  await expect(page.getByTestId('home-asof')).not.toContainText('다시 읽는 중')
})

test('a skip whose answer was lost reads the plan again, and does not call a skipped plan not skipped (#191)', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await page.route('**/skip', (route) => {
    gw.plan.plan.state = 'SKIPPED'
    return route.abort()
  })
  await page.getByTestId('plan-open').click()
  await page.getByTestId('skip-button').click()
  await page.getByTestId('skip-confirm').click()
  await expect(page.getByTestId('plan-sheet').getByTestId('plan-state')).toContainText('건너뜀')
  await expect(page.getByTestId('skip-error')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('home-status')).toContainText('건너뜀')
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the way to try a read that never answers again can be read on the halted card, in ${colorScheme} (#191)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.clock.install({ time: new Date('2000-01-03T16:00:00.000Z') })
    await open(page, haltedWithBothSides())
    const card = page.getByTestId('home-status')
    await unfold(page)
    await expect(card.getByTestId('leg-row')).toHaveCount(2)
    await hold(page, '/api/v1/plans/current')
    await comeBack(page)
    // The timer of the retry button starts with the read: the clock moves once the card says it is reading.
    await expect(card).toContainText('다시 읽는 중')
    await page.clock.fastForward(10_000)
    await expect(card.getByTestId('slow-retry')).toBeVisible()
    expect(await faintText(page, '[data-testid="home-status"]')).toEqual([])
    expect((await card.getByTestId('slow-retry').boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })
}
