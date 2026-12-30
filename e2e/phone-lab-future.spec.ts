// The phone's lab future screen (#162) below 768: the earliest retirement age, two probabilities, the range chart and the
// retirement age, with the assumptions, the save area and the limits in sheets. Runs on the synthetic fixture with a
// stand-in for the gateway's life plan; every amount here is made up.

import type { Locator, Page } from '@playwright/test'
import { newStay } from '../src/features/forecast/housingModel'
import { documentText } from '../src/features/forecast/planDocument'
import { EMPTY_FORM, type ForecastForm } from '../src/features/forecast/planModel'
import { recordCanvasText } from './canvas-text'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const ASSET = 123_456_789
const INCOME = 7_654_321
const LIVING = 3_333_333

const PLAN: ForecastForm = {
  ...EMPTY_FORM,
  currentAge: 35,
  retirementAge: 55,
  endAge: 90,
  assets: [{ ...EMPTY_FORM.assets[0]!, amountKrw: ASSET, growthKind: 'proxy', proxyId: 'SPY' }],
  incomes: [{ ...EMPTY_FORM.incomes[0]!, monthlyKrw: INCOME }],
  expenses: [{ ...EMPTY_FORM.expenses[0]!, monthlyKrw: LIVING }],
}

interface Server {
  version: number
  plan: object | null
  /** Answers every request with this instead. */
  status: number | null
  /** A write waits for this before it is answered. */
  held: Promise<void> | null
  writes: { method: string; body: string }[]
}

const stored = (form: ForecastForm): object => JSON.parse(documentText(form, '2026-12')) as object

/** The gateway's life plan: versions as §8.12 W8 has them, and nothing else. */
async function gateway(page: Page, form: ForecastForm | null = PLAN): Promise<Server> {
  const server: Server = { version: form ? 1 : 0, plan: form ? stored(form) : null, status: null, held: null, writes: [] }
  await page.route('**/api/v1/life-plan*', async (route) => {
    const request = route.request()
    const method = request.method()
    if (server.status !== null) return route.fulfill({ status: server.status, json: { code: 'unauthorized' } })
    if (method === 'GET') return route.fulfill({ json: { version: server.version, plan: server.plan } })
    const base = Number(new URL(request.url()).searchParams.get('version'))
    server.writes.push({ method, body: request.postData() ?? '' })
    await server.held
    if (base !== server.version) return route.fulfill({ status: 409, json: { code: 'conflict' } })
    if (method === 'DELETE') {
      server.version = 0
      server.plan = null
      return route.fulfill({ status: 204, body: '' })
    }
    server.version += 1
    server.plan = request.postDataJSON() as object
    return route.fulfill({ json: { version: server.version } })
  })
  return server
}

const success = (page: Page) => page.getByTestId('forecast-success')
const age = (page: Page) => page.getByTestId('phone-age')
const row = (page: Page, id: 'assumptions' | 'save' | 'limits') => page.getByTestId(`phone-row-${id}`).getByRole('button')

/** The result of the plan on screen is up, and the retirement ages have been searched. */
async function settled(page: Page): Promise<void> {
  await expect(success(page)).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-answer')).toHaveAttribute('data-stale', 'false', { timeout: 60_000 })
  await expect(page.getByTestId('forecast-earliest')).not.toHaveText('찾는 중', { timeout: 60_000 })
}

async function open(page: Page): Promise<void> {
  await page.goto('/#/forecast')
  await settled(page)
}

test('leads with the earliest retirement age, two probabilities of one size, the chart and the age', async ({ page }) => {
  await gateway(page)
  await open(page)
  await expect(page.getByTestId('forecast-earliest')).toContainText(/세부터|지금 가능|없음/)
  await expect(page.getByTestId('forecast-earliest-lowered')).toContainText(/세부터|지금 가능|없음/)
  // The three ages are told apart by their names alone.
  await expect(page.getByTestId('forecast-answer').locator('dt')).toHaveText(['기본 가정', '수익률 −2%p'])
  await expect(page.getByTestId('phone-age')).toContainText('내 은퇴 나이')
  await expect(page.getByTestId('forecast-readout')).toContainText('55세에 은퇴하면 90세까지 돈이 남을 확률')
  await expect(page.getByTestId('forecast-readout').locator('dt')).toHaveText(['기본', '수익률 −2%p'])
  await expect(page.getByTestId('forecast-readout')).toContainText('95% 구간')
  const main = success(page)
  const lowered = page.getByTestId('forecast-lowered')
  const size = (el: Element) => getComputedStyle(el).fontSize
  expect(await main.evaluate(size)).toBe(await lowered.evaluate(size))
  const [first, second] = [(await main.boundingBox())!, (await lowered.boundingBox())!]
  expect(Math.abs(first.y - second.y)).toBeLessThan(1)
  const answer = (await page.getByTestId('forecast-answer').boundingBox())!
  expect(answer.y + answer.height).toBeLessThanOrEqual(first.y)
  await expect(page.getByTestId('forecast-chart').locator('canvas').first()).toBeVisible()
  await expect(age(page)).toContainText('55세')
  await expect(page.getByTestId('tab-forecast')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('data-freshness').filter({ visible: true })).toContainText('기준')
  // The wide screen's inputs and panels are not on a phone.
  await expect(page.getByTestId('forecast-panelbar')).toHaveCount(0)
  await expect(page.getByTestId('fc-current-age')).toHaveCount(0)
  await page.getByRole('button', { name: '성공 확률 설명', exact: true }).click()
  await expect(page.locator('.tip__pop')).toContainText('5,000개')
})

test('holds the two ages, the age being tried, its chances and the chart on the first screen', async ({ page }) => {
  await gateway(page)
  await open(page)
  const bar = (await page.getByTestId('tab-forecast').boundingBox())!
  for (const part of [page.getByTestId('forecast-answer'), page.getByTestId('phone-age-up'), page.getByTestId('forecast-chart').locator('canvas')]) {
    const box = (await part.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y)
  }
  // The chart is in the card of the age and its chances, under them, and runs from padding to padding.
  const chances = (await page.getByTestId('forecast-readout').locator('dl').boundingBox())!
  const plot = (await page.getByTestId('forecast-chart').locator('canvas').boundingBox())!
  expect(plot.y).toBeGreaterThan(chances.y + chances.height)
  expect(plot.x).toBe(32)
  expect(plot.width).toBe(390 - 64)
})

test('keeps the result of the age chosen last after several presses in a row', async ({ page }) => {
  // The second page computes the same plan from the start.
  test.setTimeout(120_000)
  const server = await gateway(page, { ...PLAN, retirementAge: 45 })
  await open(page)
  const early = await success(page).textContent()
  const up = page.getByTestId('phone-age-up')
  for (let i = 0; i < 12; i++) await up.click()
  await expect(age(page)).toContainText('57세')
  await expect(up).toBeFocused()
  await settled(page)
  await expect(page.getByTestId('forecast-readout')).toContainText('57세에 은퇴하면')
  const chosen = await success(page).textContent()
  expect(chosen).not.toBe(early)

  // The same figure as the plan saved with that age, computed from a fresh start.
  server.plan = stored({ ...PLAN, retirementAge: 57 })
  await page.reload()
  await settled(page)
  await expect(success(page)).toHaveText(chosen!)
})

test('stops the retirement age at the current age and keeps the focus there', async ({ page }) => {
  await gateway(page, { ...PLAN, retirementAge: 36 })
  await open(page)
  const down = page.getByTestId('phone-age-down')
  await down.click()
  await expect(age(page)).toContainText('35세')
  await expect(down).toHaveAttribute('aria-disabled', 'true')
  await down.click({ force: true })
  await expect(age(page)).toContainText('35세')
  await expect(down).toBeFocused()
})

test('saves what was changed on the phone only when asked, and keeps it nowhere else', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  const before = await success(page).textContent()

  await row(page, 'assumptions').click()
  const sheet = page.getByTestId('phone-assumptions')
  await sheet.getByTestId('phone-expense-amount').fill('5000000')
  await sheet.getByTestId('phone-income-amount').fill('9000000')
  await sheet.getByRole('button', { name: '닫기' }).click()
  await expect(row(page, 'assumptions')).toBeFocused()
  await settled(page)
  expect(await success(page).textContent()).not.toBe(before)
  await expect(page.getByTestId('phone-row-save')).toContainText('저장하지 않은 변경이 있습니다.')
  expect(server.writes).toEqual([])
  const kept = await page.evaluate(() => [location.href, ...Object.values(localStorage), ...Object.values(sessionStorage)].join('\n'))
  for (const amount of ['5000000', '9000000', '5,000,000', '9,000,000']) expect(kept).not.toContain(amount)

  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await expect(save.getByTestId('fc-export')).toHaveCount(0)
  await expect(save.getByTestId('fc-import')).toHaveCount(0)
  await save.getByTestId('fc-save').click()
  await expect(save.getByTestId('forecast-save-status')).toHaveText('저장됨')
  await expect(save.getByTestId('forecast-save-status')).toBeFocused()
  expect(server.writes.map((w) => w.method)).toEqual(['PUT'])
  expect(server.writes[0]!.body).toContain('5000000')
  await page.keyboard.press('Escape')
  await expect(save).toBeHidden()
  await expect(row(page, 'save')).toBeFocused()
  await expect(page.getByTestId('phone-row-save')).toContainText('저장됨')
})

test('asks what to keep when another device has saved since', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  await page.getByTestId('phone-age-up').click()
  server.version = 2
  server.plan = stored({ ...PLAN, retirementAge: 62 })

  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await save.getByTestId('fc-save').click()
  await expect(save.getByTestId('forecast-save-status')).toContainText('다른 기기에서 바뀌었습니다.')
  await expect(save.getByTestId('forecast-save-status')).toBeFocused()
  expect(server.plan).toEqual(stored({ ...PLAN, retirementAge: 62 }))
  await save.getByTestId('fc-take').click()
  await expect(save.getByTestId('forecast-save-status')).toHaveText('저장됨')
  await expect(save.getByTestId('forecast-save-status')).toBeFocused()
  await save.getByRole('button', { name: '닫기' }).click()
  await expect(age(page)).toContainText('62세')
  await settled(page)
  await expect(page.getByTestId('forecast-readout')).toContainText('62세에 은퇴하면')
})

test('deletes the saved plan only after a second press, and the focus follows the question', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await save.getByTestId('fc-delete').click()
  await expect(save.getByTestId('fc-delete-no')).toBeFocused()
  await save.getByTestId('fc-delete-no').click()
  await expect(save.getByTestId('fc-delete')).toBeFocused()
  expect(server.writes).toEqual([])
  await save.getByTestId('fc-delete').click()
  await save.getByTestId('fc-delete-yes').click()
  await expect(save.getByTestId('forecast-save-note')).toContainText('지웠습니다')
  await expect(save.getByTestId('forecast-save-status')).toBeFocused()
  expect(server.writes.map((w) => w.method)).toEqual(['DELETE'])

  // A question left open does not outlive the sheet.
  await save.getByTestId('fc-save').click()
  await expect(save.getByTestId('forecast-save-status')).toHaveText('저장됨')
  await save.getByTestId('fc-delete').click()
  await page.keyboard.press('Escape')
  await row(page, 'save').click()
  await expect(save.getByTestId('forecast-delete-confirm')).toHaveCount(0)
})

test('does not call a change made while the save was on its way saved', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  await page.getByTestId('phone-age-up').click()
  let answer = () => {}
  server.held = new Promise<void>((done) => (answer = done))
  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await save.getByTestId('fc-save').click()
  await expect(save.getByTestId('forecast-save-status')).toHaveText('저장하는 중입니다.')
  await expect(save.getByTestId('forecast-save-status')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(row(page, 'save')).toBeFocused()

  const up = page.getByTestId('phone-age-up')
  await up.click()
  answer()
  await expect(page.getByTestId('phone-row-save')).toContainText('저장하지 않은 변경이 있습니다.')
  await expect(up).toBeFocused()
  expect((server.plan as { retirementAge: number }).retirementAge).toBe(56)
  await expect(age(page)).toContainText('57세')
  expect(server.writes).toHaveLength(1)
})

test('keeps an unsaved change through the end of a session, and leads to the login from the sheet', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  await page.getByTestId('phone-age-up').click()
  server.status = 401
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByTestId('phone-row-save')).toContainText('로그인이 끝났습니다.')
  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await expect(save.getByTestId('fc-save')).toBeDisabled()
  await save.getByTestId('fc-login').click()
  await expect(page).toHaveURL(/#\/home/)
  await expect(save).toBeHidden()
  await expect(page.getByTestId('tab-home')).toBeFocused()
  await page.getByTestId('tab-forecast').click()
  await expect(age(page)).toContainText('56세')
  expect(server.writes).toEqual([])
})

test('takes a saved plan off the screen when the session ends', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  await row(page, 'assumptions').click()
  await expect(page.getByTestId('phone-expense-amount')).toHaveValue('3,333,333')
  server.status = 401
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByTestId('phone-no-plan')).toContainText('화면에서 지웠습니다.')
  await expect(page.getByTestId('phone-assumptions')).toBeHidden()
  await expect(success(page)).toHaveCount(0)
  await expect(page.getByTestId('phone-no-plan').getByRole('status')).toBeFocused()
  const left = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input')].map((i) => i.value)].join('\n'))
  for (const amount of ['3,333,333', '7,654,321', '1.2억', '1.23억']) expect(left).not.toContain(amount)
})

test('says where a plan is made when there is none', async ({ page }) => {
  await gateway(page, null)
  await page.goto('/#/forecast')
  const none = page.getByTestId('phone-no-plan')
  await expect(none).toContainText('저장한 인생 계획이 없습니다.')
  await expect(none).toContainText('iPad나 Mac의 전망 탭에서 만들어')
  await expect(page.getByTestId('phone-age')).toHaveCount(0)
  await expect(page.getByTestId('data-freshness').filter({ visible: true })).toContainText('기준')
})

test('offers a login without a session, and lands on the home tab', async ({ page }) => {
  const server = await gateway(page)
  server.status = 401
  await page.goto('/#/forecast')
  const none = page.getByTestId('phone-no-plan')
  await expect(none).toContainText('로그인하면 저장한 인생 계획을 불러옵니다.')
  await none.getByRole('button', { name: '로그인' }).click()
  await expect(page).toHaveURL(/#\/home/)
  await expect(page.getByTestId('tab-home')).toBeFocused()
})

test('tries again without a gateway', async ({ page }) => {
  const server = await gateway(page)
  server.status = 503
  await page.goto('/#/forecast')
  const none = page.getByTestId('phone-no-plan')
  await expect(none).toContainText('Mac에 연결하지 못해 저장한 인생 계획을 읽지 못했습니다.')
  server.status = null
  let answer = () => {}
  await page.route('**/api/v1/life-plan*', async (route) => {
    await new Promise<void>((done) => (answer = done))
    await route.fallback()
  })
  await none.getByRole('button', { name: '다시 시도' }).click()
  await expect(none.getByRole('status')).toBeFocused()
  await expect(none).toContainText('확인하는 중입니다.')
  answer()
  await settled(page)
  await expect(page.getByTestId('phone-no-plan')).toHaveCount(0)
})

test('reads what it cannot change, and says so for several items', async ({ page }) => {
  await gateway(page, {
    ...PLAN,
    incomes: [...PLAN.incomes, { ...EMPTY_FORM.incomes[0]!, id: 'i2', name: '국민연금', kind: 'pension', monthlyKrw: 1_200_000, from: { mode: 'age', age: 65 } }],
    expenses: [...PLAN.expenses, { ...EMPTY_FORM.expenses[0]!, id: 'e2', name: '여행', monthlyKrw: 500_000, from: { mode: 'retirement', age: null } }],
    returnAdjustPct: -1,
    tax: { ...PLAN.tax, on: false },
  })
  await open(page)
  await expect(page.getByTestId('phone-hidden-conditions')).toContainText('기대수익률 −1%p 조정 · 세금 계산 끔')
  await row(page, 'assumptions').click()
  const sheet = page.getByTestId('phone-assumptions')
  await expect(sheet).toContainText('지출 항목이 여러 개라 폰에서는 읽기만 합니다.')
  await expect(sheet.getByTestId('phone-expense-amount')).toHaveCount(0)
  await expect(sheet).toContainText('여행')
  await expect(sheet).toContainText('은퇴부터')
  // One income besides the pension, which stays on iPad and Mac.
  await expect(sheet.getByTestId('phone-income-amount')).toHaveValue('7,654,321')
  await expect(sheet).toContainText('65세부터')
  await expect(sheet).toContainText('iPad와 Mac에서 고칩니다.')
})

test('says when the retirement age leaves an amount out', async ({ page }) => {
  await gateway(page, {
    ...PLAN,
    retirementAge: 41,
    expenses: [...PLAN.expenses, { ...EMPTY_FORM.expenses[0]!, id: 'e2', name: '학비', monthlyKrw: 500_000, from: { mode: 'age', age: 40 }, to: { mode: 'retirement', age: null } }],
  })
  await open(page)
  await expect(page.getByTestId('phone-unused')).toHaveCount(0)
  await page.getByTestId('phone-age-down').click()
  await expect(page.getByTestId('phone-unused')).toContainText('학비')
})

test('keeps the limits of the material one press away', async ({ page }) => {
  await gateway(page)
  await open(page)
  await expect(page.getByTestId('phone-row-limits')).toContainText('재료')
  await row(page, 'limits').click()
  const sheet = page.getByTestId('phone-limits')
  await expect(sheet).toContainText('자료보다 나쁜 시장 환경은 만들지 못합니다.')
  await expect(sheet).toContainText('건강보험료')
  await expect(sheet).toContainText('SPY')
  await sheet.getByRole('button', { name: '계산 방법 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('리밸런싱은 월말에만')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(row(page, 'limits')).toBeFocused()
  // The engine's own warnings are on the screen itself.
  await expect(page.getByTestId('phone-warnings')).toContainText('세금은 추정입니다.')
})

test('closes a sheet when another screen is shown', async ({ page }) => {
  await gateway(page)
  await open(page)
  await row(page, 'assumptions').click()
  await page.evaluate(() => (location.hash = '#/lab'))
  await expect(page.getByTestId('phone-assumptions')).toBeHidden()
  await page.evaluate(() => (location.hash = '#/forecast'))
  await expect(page.getByTestId('phone-assumptions')).toBeHidden()
})

test('says why when the calculation cannot run', async ({ page }) => {
  await gateway(page)
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await page.route('**/*.wasm', (route) => route.abort())
  await page.getByTestId('tab-forecast').click()
  await expect(page.getByTestId('forecast-error')).toContainText(/\S/, { timeout: 30_000 })
})

test('keeps the plan when the phone is turned', async ({ page }) => {
  await gateway(page)
  await open(page)
  await page.getByTestId('phone-age-up').click()
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(page.getByTestId('fc-retirement-age')).toHaveValue('56')
  await expect(page.getByTestId('forecast-panelbar')).toBeAttached()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(age(page)).toContainText('56세')
})

test('does not move the chart when the retirement answer arrives', async ({ page }) => {
  await gateway(page)
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  await page.route('**/*.wasm', async (route) => {
    asked += 1
    if (asked > 1) await held
    await route.fallback()
  })
  await page.getByTestId('tab-forecast').click()
  await expect(success(page)).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-earliest')).toHaveText('찾는 중')
  const chart = page.getByTestId('forecast-chart')
  const before = (await chart.boundingBox())!
  release()
  await expect(page.getByTestId('forecast-earliest')).toContainText('세', { timeout: 60_000 })
  expect((await chart.boundingBox())!.y).toBe(before.y)
})

test('keeps the age buttons where they are while the next result computes', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await gateway(page)
  await open(page)
  const up = page.getByTestId('phone-age-up')
  const at = async (): Promise<number> => Math.round((await up.boundingBox())!.y)
  const before = await at()
  // Seen while it computes, however short that is: every place the button is drawn at until the result is up.
  await page.evaluate(() => {
    const seen = new Set<string>()
    const button = document.querySelector('[data-testid="phone-age-up"]')!
    const age = document.querySelector('[data-testid="phone-age"]')!
    const look = () => {
      seen.add(`${Math.round(button.getBoundingClientRect().y)}`)
      if (age.textContent!.includes('계산하는 중')) (window as { said?: boolean }).said = true
      requestAnimationFrame(look)
    }
    new MutationObserver(() => {
      if (age.textContent!.includes('계산하는 중')) (window as { said?: boolean }).said = true
    }).observe(age, { subtree: true, childList: true, characterData: true })
    look()
    Object.assign(window, { seen })
  })
  for (let i = 0; i < 4; i++) await up.click()
  await settled(page)
  await expect(age(page)).not.toContainText('계산하는 중')
  expect(await page.evaluate(() => (window as { said?: boolean }).said)).toBe(true)
  expect(await page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen])).toEqual([String(before)])
})

test('says when a purchase cannot be paid for, and which month an older plan is of', async ({ page }) => {
  const server = await gateway(page)
  // Today's rented home, then a purchase far beyond the money there is.
  const stays = [
    { ...newStay([]), kind: 'monthlyRent' as const, depositKrw: 10_000_000, monthlyRentKrw: 700_000 },
    { ...newStay([{ id: 'h1' }]), from: 36, kind: 'own' as const, priceKrw: 9_000_000_000, acquisitionCostPct: 1.5, holdingCostPct: 0.3 },
  ]
  server.plan = JSON.parse(documentText({ ...PLAN, stays }, '2026-01')) as object
  await page.setViewportSize({ width: 320, height: 700 })
  await open(page)
  await expect(page.getByTestId('forecast-shortfall')).toContainText('100.0%')
  await expect(page.getByTestId('phone-hidden-conditions')).toContainText('집 2곳')
  await expect(page.getByTestId('forecast')).toContainText('금액과 나이는 2026-01 말 기준입니다.')
  expect(await overflowOffenders(page)).toEqual([])
})

test('writes amounts beside the chart of a short 320px phone, its ends and the retirement age', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await recordCanvasText(page)
  // Amounts that spread the log axis over several decades.
  await gateway(page, { ...PLAN, assets: [{ ...PLAN.assets[0]!, amountKrw: 10_000_000_000 }] })
  await open(page)
  const written = () =>
    page.getByTestId('forecast-chart').locator('canvas').first().evaluate((canvas) => {
      const read = (window as unknown as { canvasText(c: HTMLCanvasElement): [string, number][] }).canvasText
      return read(canvas as HTMLCanvasElement).map(([text]) => text)
    })
  await expect.poll(written).toContain('지금')
  expect(await written()).toEqual(expect.arrayContaining(['90세', '55세', '은퇴']))
  // The lines are named over the plot, not on it, where the names would meet.
  expect(await written()).not.toContain('중앙값')
  await expect(page.getByTestId('forecast-reading').locator('dt')).toHaveText(['중앙값', '25–75%', '하위 5%'])
  // Short units in a column of their own, three or four of them.
  const amounts = (await written()).filter((text) => /^(0|[\d,.]+[만억조])$/.test(text))
  expect(amounts.length).toBeGreaterThanOrEqual(3)
  expect(amounts.length).toBeLessThanOrEqual(4)
})

for (const [width, height] of [
  [320, 700],
  [390, 844],
  [402, 874],
] as const) {
  test(`fits ${width} with 44px presses`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await gateway(page)
    await open(page)
    // The earliest retirement age, the two chances and the age being tried are on the first screen.
    await expect(page.getByTestId('forecast-earliest')).toBeInViewport({ ratio: 1 })
    await expect(success(page)).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('forecast-chart').locator('canvas').first()).toBeInViewport()
    await expect(page.getByTestId('phone-age-up')).toBeInViewport({ ratio: 1 })
    const small = async (scope: string): Promise<string[]> =>
      page.evaluate((selector) => {
        const out: string[] = []
        for (const el of document.querySelectorAll(`${selector} :is(button, select, summary, .field__box, .segmented__item span)`)) {
          if (el.matches('.tip__btn, .tip__close')) continue
          const box = el.getBoundingClientRect()
          if (box.width === 0 || box.height === 0) continue
          if (box.height < 43.5 || box.width < 43.5) out.push(`${el.tagName.toLowerCase()} ${el.textContent?.slice(0, 20)} ${Math.round(box.width)}x${Math.round(box.height)}`)
        }
        return out
      }, scope)
    expect(await small('[data-testid="forecast"]')).toEqual([])
    expect(await overflowOffenders(page)).toEqual([])
    for (const id of ['assumptions', 'save', 'limits'] as const) {
      await row(page, id).click()
      const testId = `phone-${id}`
      await expect(page.getByTestId(testId)).toBeVisible()
      expect(await small(`[data-testid="${testId}"]`), id).toEqual([])
      expect(await overflowOffenders(page), id).toEqual([])
      await page.getByTestId(testId).getByRole('button', { name: '닫기' }).click()
      await expect(page.getByTestId(testId)).toBeHidden()
    }
  })
}

test.describe('from 768', () => {
  test.use({ viewport: { width: 768, height: 1024 } })

  test('the forecast is as it was', async ({ page }) => {
    await gateway(page)
    await page.goto('/#/forecast')
    await expect(success(page)).toContainText('%', { timeout: 30_000 })
    await expect(page.getByTestId('forecast-panelbar')).toBeVisible()
    await expect(page.getByTestId('fc-current-age')).toBeVisible()
    await expect(page.getByTestId('phone-age')).toHaveCount(0)
  })
})

const fact = (page: Page, name: string) =>
  page.getByTestId('phone-assumptions').locator('.pfut__facts > div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${name}$`) }) }).locator('dd')

test('says an amount is blank instead of showing 0 or a part of the sum', async ({ page }) => {
  const asset = PLAN.assets[0]!
  await gateway(page, { ...PLAN, cashKrw: null, assets: [asset, { ...asset, id: 'a2', amountKrw: null }] })
  await page.goto('/#/forecast')
  await row(page, 'assumptions').click()
  await expect(fact(page, '투자자산 합계')).toHaveText('비어 있음')
  await expect(fact(page, '현금')).toHaveText('비어 있음')
})

test('says beside the result which cells the saved plan could not be read into', async ({ page }) => {
  const server = await gateway(page)
  server.plan = { ...server.plan!, inflationPct: 'x' }
  await open(page)
  await expect(page.getByTestId('phone-unread')).toContainText('읽지 못해 비우거나 기본값으로 둔 칸: inflationPct.')
})

test('says in words that the figures are of earlier conditions, in a place it always holds', async ({ page }) => {
  await gateway(page)
  await open(page)
  const line = page.getByTestId('phone-stale')
  await expect(line).toHaveText('')
  const block = page.getByTestId('forecast-reading')
  const before = (await block.boundingBox())!
  await row(page, 'assumptions').click()
  await page.getByTestId('phone-expense-amount').fill('')
  await page.getByTestId('phone-expense-amount').blur()
  await page.keyboard.press('Escape')
  await expect(line).toHaveText('이전 조건')
  // The figures are dimmed, the line that says why is not.
  expect(await dimmed(line)).toBe(1)
  expect(await dimmed(block.locator('dd').first())).toBeCloseTo(0.55, 2)
  // It stands in the line of the age, so saying it moves nothing.
  expect((await block.boundingBox())!.height).toBe(before.height)
})

/** Empties the living cost, which leaves a plan that cannot be computed. */
async function clearExpense(page: Page): Promise<void> {
  await row(page, 'assumptions').click()
  await page.getByTestId('phone-expense-amount').fill('')
  await page.getByTestId('phone-expense-amount').blur()
  await page.keyboard.press('Escape')
}

/** The product of the opacities an element is drawn with. */
const dimmed = (locator: Locator) =>
  locator.evaluate((el) => {
    let product = 1
    for (let node: Element | null = el; node; node = node.parentElement) product *= Number(getComputedStyle(node).opacity)
    return product
  })

test("says the threshold of the earliest age, and today's money in the reading of the chart", async ({ page }) => {
  await gateway(page)
  await open(page)
  await expect(page.getByTestId('forecast-answer')).toContainText('성공 확률 90% 기준')
  await expect(page.getByTestId('forecast-reading')).toContainText('오늘 구매력')
})

test('keeps the words of the rows inside their card', async ({ page }) => {
  await gateway(page)
  await open(page)
  const card = (await page.getByRole('list', { name: '인생 계획' }).boundingBox())!
  const words = (await page.getByTestId('phone-row-save').locator('.plist__title').boundingBox())!
  expect(words.x - card.x).toBeGreaterThanOrEqual(16)
})

test('says the save state once, and asks again in red before deleting', async ({ page }) => {
  await gateway(page)
  await open(page)
  await expect(page.getByTestId('phone-row-save')).toContainText('저장됨')
  await expect(page.getByTestId('phone-row-save')).not.toContainText('불러왔습니다')
  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  const fill = (el: Element) => getComputedStyle(el).backgroundColor
  // Before the question it is quiet: red words on a wash. The full red is the answer that deletes.
  expect(await save.getByTestId('fc-delete').evaluate(fill)).not.toBe('rgb(215, 0, 21)')
  expect(await save.getByTestId('fc-delete').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(201, 0, 20)')
  await save.getByTestId('fc-delete').click()
  expect(await save.getByTestId('fc-delete-yes').evaluate(fill)).toBe('rgb(215, 0, 21)')
})

test('opens its sheets with no field chosen', async ({ page }) => {
  await gateway(page)
  await open(page)
  for (const id of ['assumptions', 'save', 'limits'] as const) {
    await row(page, id).click()
    const sheet = page.getByTestId(`phone-${id}`)
    await expect(sheet).toBeVisible()
    expect(await page.evaluate(() => document.activeElement?.matches('input, select, textarea')), id).toBe(false)
    await sheet.getByRole('button', { name: '닫기' }).click()
    await expect(row(page, id)).toBeFocused()
  }
})

for (const [name, width, size] of [['at 320', 320, '100%'], ['with doubled text', 390, '200%']] as const) {
  test(`keeps each "?" on the line of its last word ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await gateway(page)
    await page.goto('/#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    await settled(page)
    const alone = (scope: string) =>
      page.evaluate(
        (selector) =>
          [...document.querySelectorAll(`${selector} .pfut__tail`)].filter((tail) => {
            const range = document.createRange()
            range.selectNodeContents(tail.firstChild!)
            const word = range.getClientRects()[0]!
            const mark = tail.querySelector('.tip__btn')!.getBoundingClientRect()
            return mark.top > word.bottom || mark.bottom < word.top
          }).length,
        scope,
      )
    await expect(page.locator('.pfut__scroll .pfut__tail')).toHaveCount(2)
    expect(await alone('.pfut__scroll')).toBe(0)
    await row(page, 'limits').click()
    await expect(page.getByTestId('phone-limits').locator('.pfut__tail')).toHaveCount(1)
    expect(await alone('[data-testid="phone-limits"]')).toBe(0)
  })
}

test('lists the assumptions that move the result', async ({ page }) => {
  const asset = PLAN.assets[0]!
  await gateway(page, {
    ...PLAN,
    cashRatePct: 1.5,
    monthlyInvestmentKrw: 2_000_000,
    monthlyInvestmentGrowthPct: 4,
    assets: [asset, { ...asset, id: 'a2', name: '퇴직연금', kind: 'pension', accessAge: 60, contributionKrw: 500_000, contributionGrowthPct: null }],
    incomes: [{ ...PLAN.incomes[0]!, growthPct: 3 }],
  })
  await page.goto('/#/forecast')
  await row(page, 'assumptions').click()
  const sheet = page.getByTestId('phone-assumptions')
  await expect(sheet).toContainText('SPY')
  await expect(fact(page, '월 투자액')).toContainText('200만원')
  await expect(fact(page, '월 투자액')).toContainText('연 4%')
  await expect(fact(page, '현금 금리')).toContainText('1.5%')
  await expect(fact(page, '퇴직연금')).toContainText('60세부터')
  await expect(fact(page, '퇴직연금')).toContainText('50만원')
  await expect(sheet).toContainText('연 3%')
})

test('warns on the first screen that a fixed rate has no ups and downs', async ({ page }) => {
  await gateway(page, { ...PLAN, assets: [{ ...PLAN.assets[0]!, growthKind: 'fixed', ratePct: 3, proxyId: null }] })
  await open(page)
  await expect(page.getByTestId('phone-fixed')).toContainText('오르내림이 없어')
})

/** Across how many columns of the chart, in CSS pixels, this colour is drawn: a line crosses them, a dot does not. */
const spanned = (page: Page, rgb: readonly number[]) =>
  page
    .getByTestId('forecast')
    .locator('.pfut__chart canvas')
    .evaluateAll((canvases, [r, g, b]) => {
      const columns = new Set<number>()
      for (const canvas of canvases as HTMLCanvasElement[]) {
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
        for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 200 && Math.abs(data[i]! - r!) < 4 && Math.abs(data[i + 1]! - g!) < 4 && Math.abs(data[i + 2]! - b!) < 4) columns.add(Math.floor((i / 4) % canvas.width / devicePixelRatio))
      }
      return columns.size
    }, rgb)

for (const [colorScheme, accent] of [['light', [0x4b, 0x4d, 0xed]], ['dark', [0x9d, 0x9b, 0xff]]] as const) {
  test(`draws the middle line in the accent colour from the first paint, and after widening and back, in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await gateway(page)
    await open(page)
    await expect.poll(() => spanned(page, accent)).toBeGreaterThan(150)
    await page.setViewportSize({ width: 1024, height: 844 })
    await expect(page.locator('.pfut__chart')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await settled(page)
    await expect.poll(() => spanned(page, accent)).toBeGreaterThan(150)
  })
}

/** The lines of text under the figures that the old-result line would lie over. */
const covered = (page: Page) =>
  page.getByTestId('phone-stale').evaluate((old) => {
    // What is written for a screen reader only covers nothing, though its box of one pixel holds tall text.
    const words = (el: Element): DOMRect[] => {
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const rects: DOMRect[] = []
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (node.parentElement!.closest('.visually-hidden')) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        rects.push(...range.getClientRects())
      }
      return rects
    }
    const mine = words(old)
    return [...document.querySelectorAll('.pfut__scroll :is(p, li, dt, dd, button, b)')]
      .filter((el) => el !== old && !old.contains(el) && !el.contains(old) && getComputedStyle(el).visibility !== 'hidden')
      .filter((el) => words(el).some((a) => mine.some((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)))
      .map((el) => el.textContent!.trim().slice(0, 30))
  })

for (const [name, width, size] of [['at 320', 320, '100%'], ['with doubled text', 390, '200%']] as const) {
  test(`says that the figures are old without covering anything or moving the age buttons, ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    // A month other than this one, so that the line about it stands right under the figures.
    await gateway(page, { ...PLAN, asOf: '2000-01' })
    await page.goto('/#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    await settled(page)
    const up = page.getByTestId('phone-age-up')
    await up.scrollIntoViewIfNeeded()
    const before = (await up.boundingBox())!
    await up.click()
    await expect(page.getByTestId('phone-stale')).not.toHaveText('', { timeout: 10_000 })
    expect(await covered(page)).toEqual([])
    const during = (await up.boundingBox())!
    expect(during.y).toBeCloseTo(before.y, 0)
  })
}

test('keeps the age larger than its threshold when the text is doubled', async ({ page }) => {
  await gateway(page)
  await page.goto('/#/forecast')
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await settled(page)
  const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize)
  const age = await page.getByTestId('forecast-earliest').evaluate(size)
  expect(age).toBeGreaterThan(await page.getByTestId('forecast-answer').locator('dt').first().evaluate(size))
  expect(await overflowOffenders(page)).toEqual([])
})

for (const width of [320, 390]) {
  test(`writes each assumption's name whole beside a long value at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await gateway(page, { ...PLAN, tax: { ...PLAN.tax, on: true } })
    await open(page)
    await row(page, 'assumptions').click()
    const sheet = page.getByTestId('phone-assumptions')
    for (const name of ['투자자산', '세금']) {
      const term = sheet.locator('.pfut__facts dt', { hasText: new RegExp(`^${name}$`) })
      const lines = await term.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getClientRects().length
      })
      expect(lines, name).toBe(1)
    }
    expect(await overflowOffenders(page)).toEqual([])
  })
}

type Mode = 'run' | 'hold' | 'fail'

/**
 * Puts the two workers under the test's hand, before the page is opened: what is asked of the forecast or of the search of
 * the ages is answered, kept back until released, or fails as a worker that stopped does. It stops only once it is up:
 * a worker that never started is no failure, the client then computes in the page (src/engine-client/client.ts).
 */
async function workers(page: Page, start: { forecast?: Mode; search?: Mode } = {}): Promise<(change: { forecast?: Mode; search?: Mode }) => Promise<void>> {
  await page.addInitScript((from) => {
    type Kind = 'forecast' | 'search'
    const post = Worker.prototype.postMessage as (this: Worker, ...args: unknown[]) => void
    const modes: Record<Kind, string> = { forecast: 'run', search: 'run', ...from }
    const held: { kind: Kind; worker: Worker; args: unknown[] }[] = []
    const up = new WeakMap<Worker, Promise<void>>()
    const send = (kind: Kind, worker: Worker, args: unknown[]) => {
      if (modes[kind] === 'hold') held.push({ kind, worker, args })
      else if (modes[kind] === 'fail') void up.get(worker)!.then(() => setTimeout(() => worker.dispatchEvent(new ErrorEvent('error', { message: 'stopped', cancelable: true })), 0))
      else post.apply(worker, args)
    }
    Object.assign(window, {
      setWorkers(change: Partial<Record<Kind, string>>) {
        Object.assign(modes, change)
        for (const job of held.splice(0)) send(job.kind, job.worker, job.args)
      },
    })
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      // The first message goes out as the worker is made, before it can have said that it is ready.
      if (!up.has(this)) up.set(this, new Promise((resolve) => this.addEventListener('message', () => resolve(), { once: true })))
      const message = args[0] as { type?: string; options?: { retirementSearch?: boolean } }
      // The search of the ages goes to a pool of workers as shards of its paths, where there is more than one core.
      if (message.type !== 'forecast' && message.type !== 'searchShard') return post.apply(this, args)
      send(message.options?.retirementSearch ? 'search' : 'forecast', this, args)
    } as typeof Worker.prototype.postMessage
  }, start)
  return (change) => page.evaluate((next) => (window as unknown as { setWorkers(c: object): void }).setWorkers(next), change)
}

/** Where everything from the first card down to the plot stands. Nothing is scrolled between two calls. */
async function layout(page: Page) {
  await expect(page.getByTestId('forecast-chart').locator('canvas').first()).toBeVisible()
  const box = async (locator: Locator) => (await locator.boundingBox())!
  return {
    first: await box(page.getByTestId('forecast-answer')),
    down: await box(page.getByTestId('phone-age-down')),
    up: await box(page.getByTestId('phone-age-up')),
    odds: await box(page.getByTestId('forecast-readout').locator('dl')),
    reading: await box(page.getByTestId('forecast-reading')),
    plot: await box(page.getByTestId('forecast-chart').locator('canvas').first()),
  }
}

const SIZES = [
  [390, '100%'],
  [375, '100%'],
  [320, '100%'],
  [390, '200%'],
  [320, '200%'],
] as const

const NEVER: ForecastForm = { ...PLAN, expenses: [{ ...PLAN.expenses[0]!, monthlyKrw: 90_000_000 }] }
const RICH: ForecastForm = { ...PLAN, assets: [{ ...PLAN.assets[0]!, amountKrw: 90_000_000_000 }] }

const ANSWERS: [name: string, plan: ForecastForm, bar: number, mode: Mode, short: RegExp | string, full: RegExp | string][] = [
  ['an age reaches the bar', PLAN, 99.5, 'run', /^\d+세부터$/, /^\d+세부터$/],
  ['no age reaches the bar', NEVER, 100, 'run', '없음', '100% 이상인 나이 없음'],
  ['it can be left now', RICH, 99.5, 'run', '지금 가능', '지금 바로 가능'],
  ['it can be left now at a bar of 100%', RICH, 100, 'run', '지금 가능', '지금 바로 가능'],
  ['the search fails', PLAN, 100, 'fail', '계산 못 함', '계산하지 못했습니다'],
]

for (const [name, plan, bar, mode, short, full] of ANSWERS) {
  for (const [width, size] of SIZES) {
    test(`keeps the answer on one line and moves nothing when ${name}, at ${width} and text ${size}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await gateway(page, { ...plan, successThresholdPct: bar })
      // Held before the page asks: a search posted ahead of the hold would answer by itself.
      const set = await workers(page, { search: 'hold' })
      await page.goto('/#/forecast')
      await page.addStyleTag({ content: `html { font-size: ${size} }` })
      await expect(success(page)).toContainText('%', { timeout: 30_000 })
      await expect(page.getByTestId('forecast-earliest')).toHaveText('찾는 중')
      await expect(page.getByTestId('forecast-answer')).toContainText(`성공 확률 ${bar}% 기준`)
      const before = await layout(page)
      await set({ search: mode })
      const main = page.getByTestId('forecast-earliest')
      await expect(main).toHaveText(short, { timeout: 60_000 })
      await expect(page.getByTestId('forecast-answer').locator('dd').first()).toContainText(full)
      expect(await layout(page)).toEqual(before)
      // Each answer is one line, in the large size.
      for (const id of ['forecast-earliest', 'forecast-earliest-lowered']) {
        const [lines, font, root] = await page.getByTestId(id).evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return [new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size, parseFloat(getComputedStyle(el).fontSize), parseFloat(getComputedStyle(document.documentElement).fontSize)]
        })
        expect(lines, id).toBe(1)
        expect(font, id).toBe(1.75 * root!)
      }
      expect(await overflowOffenders(page)).toEqual([])
    })
  }
}

for (const [width, size] of SIZES) {
  test(`dims an answer of earlier conditions and says so in its caption, moving nothing, at ${width} and text ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await gateway(page, { ...PLAN, successThresholdPct: 99.5 })
    const set = await workers(page)
    await page.goto('/#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    await settled(page)
    const card = page.getByTestId('forecast-answer')
    const names = card.locator('dt')
    await expect(names).toHaveText(['기본 가정', '수익률 −2%p'])
    await page.getByTestId('phone-age-up').scrollIntoViewIfNeeded()
    const before = await layout(page)
    await set({ forecast: 'hold', search: 'hold' })
    await page.getByTestId('phone-age-up').click()
    await expect(names).toHaveText(['기본 가정 · 이전 조건', '−2%p · 이전 조건'])
    await expect(page.getByTestId('phone-stale')).toHaveText('이전 조건')
    expect(await layout(page)).toEqual(before)
    expect(await dimmed(page.getByTestId('forecast-earliest'))).toBeCloseTo(0.55, 2)
    expect(await dimmed(names.first())).toBe(1)
    // The chances arrive; the ages are still of the age before.
    await set({ forecast: 'run' })
    await expect(page.getByTestId('forecast-readout')).toContainText('56세에 은퇴하면', { timeout: 30_000 })
    await expect(page.getByTestId('phone-stale')).toHaveText('')
    await expect(names.first()).toContainText('이전 조건')
    expect(await layout(page)).toEqual(before)
    expect(await overflowOffenders(page)).toEqual([])
    await set({ search: 'run' })
    await expect(names).toHaveText(['기본 가정', '수익률 −2%p'], { timeout: 60_000 })
    expect(await layout(page)).toEqual(before)
  })
}

for (const [stopped, stop] of [
  ['a field is cleared', async (page: Page) => clearExpense(page)],
  [
    'the next run fails',
    async (page: Page, set: Awaited<ReturnType<typeof workers>>) => {
      await set({ forecast: 'fail' })
      await page.getByTestId('phone-age-up').click()
    },
  ],
] as const) {
  test(`says it could not compute, not that it is still looking, when ${stopped} before the search answered`, async ({ page }) => {
    await gateway(page)
    const set = await workers(page, { search: 'hold' })
    await page.goto('/#/forecast')
    await expect(success(page)).toContainText('%', { timeout: 30_000 })
    await expect(page.getByTestId('forecast-earliest')).toHaveText('찾는 중')
    await stop(page, set)
    await expect(page.getByTestId('forecast-earliest')).toHaveText('계산 못 함', { timeout: 30_000 })
    await expect(page.getByTestId('forecast-earliest-lowered')).toHaveText('계산 못 함')
  })

  test(`keeps the ages the search had answered, as of earlier conditions, when ${stopped} after it`, async ({ page }) => {
    await gateway(page)
    const set = await workers(page)
    await open(page)
    const found = (await page.getByTestId('forecast-earliest').textContent())!
    expect(found).toMatch(/세부터$/)
    await stop(page, set)
    await expect(page.getByTestId('forecast-answer')).toHaveAttribute('data-stale', 'true', { timeout: 30_000 })
    await expect(page.getByTestId('forecast-earliest')).toHaveText(found)
    await expect(page.getByTestId('forecast-answer').locator('dt').first()).toHaveText('기본 가정 · 이전 조건')
  })
}

test('keeps the chosen age on screen when a later search fails, and calls no failure the answer of earlier conditions', async ({ page }) => {
  await gateway(page)
  const set = await workers(page)
  await open(page)
  await pressPlot(page, 0.5)
  const chosen = await page.getByTestId('forecast-reading').locator('b').textContent()
  expect(chosen).not.toBe('90세')
  await set({ search: 'fail' })
  await page.getByTestId('phone-age-up').click()
  await expect(page.getByTestId('forecast-earliest')).toHaveText('계산 못 함', { timeout: 60_000 })
  await expect(page.getByTestId('forecast-earliest-lowered')).toHaveText('계산 못 함')
  await expect(page.getByTestId('forecast-answer').locator('dt')).toHaveText(['기본 가정', '수익률 −2%p'])
  await expect(page.getByTestId('forecast-answer')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('forecast-reading').locator('b')).toHaveText(chosen!)
  await expect(page.getByTestId('phone-stale')).toHaveText('')
  await expect(page.getByTestId('forecast-search-error')).toBeVisible()
})

test('says beside the odds, on the first screen, that a cell was not read and that a fixed rate has no swings', async ({ page }) => {
  const server = await gateway(page, { ...PLAN, assets: [{ ...PLAN.assets[0]!, growthKind: 'fixed', ratePct: 3, proxyId: null }] })
  server.plan = { ...server.plan!, inflationPct: 'x' }
  for (const [width, height] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height })
    await open(page)
    const bar = (await page.getByTestId('tab-forecast').boundingBox())!
    for (const words of ['저장본에 못 읽은 칸이 있습니다.', '고정 수익률 자산이 있어']) {
      const box = (await page.getByTestId('forecast-readout').getByText(words).boundingBox())!
      expect(box.y + box.height, words).toBeLessThanOrEqual(bar.y)
    }
    await expect(page.getByTestId('phone-unread')).toContainText('inflationPct')
    await expect(page.getByTestId('phone-fixed')).toContainText('오르내림이 없어')
  }
})

/** A press on the plot, this share of the way from its left edge. */
async function pressPlot(page: Page, share: number): Promise<void> {
  const plot = page.getByTestId('forecast-chart').locator('canvas').first()
  await plot.scrollIntoViewIfNeeded()
  const box = (await plot.boundingBox())!
  await page.mouse.click(box.x + box.width * share, box.y + box.height / 2)
}

/** The columns of the plot, in CSS pixels from its left, that hold the vertical cursor line (DOM overlay or canvas). */
const inkColumns = (page: Page) =>
  page
    .getByTestId('forecast-chart')
    .evaluate((chart) => {
      const c = chart.querySelector('canvas')
      if (!c) return []
      const cBox = c.getBoundingClientRect()
      const cursor = chart.querySelector('.pfut__cursor')
      if (cursor) {
        const box = cursor.getBoundingClientRect()
        return [box.left - cBox.left + box.width / 2]
      }
      // A chart may have read the wide screen's ink on its first paint, a shade off the phone's.
      const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()
      const probe = document.createElement('canvas').getContext('2d')!
      probe.fillStyle = ink
      probe.fillRect(0, 0, 1, 1)
      const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
      const counts = new Map<number, number>()
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! < 250 || Math.abs(data[i]! - r!) > 40 || Math.abs(data[i + 1]! - g!) > 40 || Math.abs(data[i + 2]! - b!) > 40) continue
        const x = (i / 4) % c.width
        counts.set(x, (counts.get(x) ?? 0) + 1)
      }
      return [...counts].filter(([, n]) => n > c.height / 2).map(([x]) => x / (c.width / c.clientWidth))
    })

/** Waits for the plot to draw its one line near here: the words change a frame before the canvas does. */
const lineAt = (page: Page, x: number) =>
  expect
    .poll(async () => {
      const found = await inkColumns(page)
      return found.length > 0 && found.every((at) => Math.abs(at - x) < 6) ? 'there' : found
    })
    .toBe('there')

test('reads the last age before a press, each row led by its mark, so that it is the legend too', async ({ page }) => {
  await gateway(page)
  await open(page)
  const reading = page.getByTestId('forecast-reading')
  // What the amounts are of, so that none is taken for what is held today.
  await expect(reading.locator('p').first()).toHaveText(/^90세에 쓸 수 있는 자산( · )?오늘 구매력/)
  await expect(reading.locator('dt')).toHaveText(['중앙값', '25–75%', '하위 5%'])
  for (const value of await reading.locator('dd').all()) await expect(value).toContainText('원')
  await expect(reading.locator('dt > .pfut__mark')).toHaveCount(3)
  const looks = await reading.locator('dt > .pfut__mark').evaluateAll((marks) =>
    marks.map((m) => {
      const { borderTopStyle, borderTopWidth, backgroundColor } = getComputedStyle(m)
      return `${borderTopWidth === '0px' ? 'no line' : borderTopStyle}, ${backgroundColor === 'rgba(0, 0, 0, 0)' ? 'no fill' : 'filled'}`
    }),
  )
  expect(looks).toEqual(['solid, no fill', 'no line, filled', 'dotted, no fill'])
  await expect(page.locator('.pfut__key')).toHaveCount(0)
  expect(await inkColumns(page)).toEqual([])
})

test('reads a pressed or dragged age with a line at it, which a press outside or a second press leaves', async ({ page }) => {
  await gateway(page)
  await open(page)
  const reading = page.getByTestId('forecast-reading')
  const age = reading.locator('b')
  const plot = page.getByTestId('forecast-chart').locator('canvas').first()
  await plot.scrollIntoViewIfNeeded()
  const [box, block] = [(await plot.boundingBox())!, (await reading.boundingBox())!]
  await pressPlot(page, 0.4)
  await expect(age).not.toHaveText('90세')
  const first = (await age.textContent())!
  await lineAt(page, box.width * 0.4)
  // The values stand above the plot: nothing lies over the lines, and nothing moves.
  expect(await plot.boundingBox()).toEqual(box)
  expect(await reading.boundingBox()).toEqual(block)
  expect(block.y + block.height).toBeLessThanOrEqual(box.y + 1)

  await pressPlot(page, 0.4)
  await expect(age).toHaveText(first)
  await page.getByTestId('forecast-answer').locator('dt').first().click()
  await expect(age).toHaveText(first)

  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(age).not.toHaveText(first)
  await lineAt(page, box.width * 0.7)
  const dragged = (await age.textContent())!
  // A pointer that only passes over the plot changes neither.
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2, { steps: 4 })
  await expect(age).toHaveText(dragged)
  await lineAt(page, box.width * 0.7)

  // The age stays through the steps of the retirement age, so that two of them can be compared.
  const value = reading.locator('dd').first()
  const before = await value.textContent()
  await page.getByTestId('phone-age-up').click()
  await settled(page)
  await expect(age).toHaveText(dragged)
  await page.getByTestId('phone-age-down').click()
  await settled(page)
  await expect(age).toHaveText(dragged)
  await expect(value).toHaveText(before!)
})

test('takes an age from a finger: a tap or a sideways drag, and not a swipe that scrolls the page', async ({ page }) => {
  await gateway(page)
  await open(page)
  const age = page.getByTestId('forecast-reading').locator('b')
  const plot = page.getByTestId('forecast-chart').locator('canvas').first()
  await plot.scrollIntoViewIfNeeded()
  const box = (await plot.boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y! }] })
  const drag = async (from: [number, number], to: [number, number]) => {
    await touch('touchStart', ...from)
    for (let i = 1; i <= 8; i++) await touch('touchMove', from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8)
    await touch('touchEnd')
  }
  const at = (share: number): [number, number] => [box.x + box.width * share, box.y + box.height / 2]

  // A swipe up over the plot scrolls the page and reads no other age.
  const top = () => page.locator('.pfut__scroll').evaluate((el) => el.scrollTop)
  const before = await top()
  await drag(at(0.4), [box.x + box.width * 0.4, box.y - 150])
  await expect.poll(top).toBeGreaterThan(before)
  await expect(age).toHaveText('90세')
  expect(await inkColumns(page)).toEqual([])

  await plot.scrollIntoViewIfNeeded()
  const moved = (await plot.boundingBox())!
  box.y = moved.y
  await plot.tap({ position: { x: box.width * 0.4, y: box.height / 2 } })
  await expect(age).not.toHaveText('90세')
  await lineAt(page, box.width * 0.4)
  const tapped = (await age.textContent())!
  await drag(at(0.3), at(0.7))
  await lineAt(page, box.width * 0.7)
  await expect(age).not.toHaveText(tapped)
})

test('leaves a slanted swipe, more up than across, to the page', async ({ page }) => {
  await gateway(page)
  await open(page)
  const plot = page.getByTestId('forecast-chart').locator('canvas').first()
  await plot.scrollIntoViewIfNeeded()
  const box = (await plot.boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y! }] })
  const top = () => page.locator('.pfut__scroll').evaluate((el) => el.scrollTop)
  const before = await top()
  const from = { x: box.x + box.width * 0.3, y: box.y + box.height / 2 }
  await touch('touchStart', from.x, from.y)
  // Every step goes 7px across and 9px up.
  for (let i = 1; i <= 16; i++) await touch('touchMove', from.x + 7 * i, from.y - 9 * i)
  await touch('touchEnd')
  await expect.poll(top).toBeGreaterThan(before)
  await expect(page.getByTestId('forecast-reading').locator('b')).toHaveText('90세')
  expect(await inkColumns(page)).toEqual([])
})

test('goes back to the last age when another saved plan is loaded', async ({ page }) => {
  const server = await gateway(page)
  await open(page)
  await pressPlot(page, 0.4)
  const age = page.getByTestId('forecast-reading').locator('b')
  await expect(age).not.toHaveText('90세')
  await page.getByTestId('phone-age-up').click()
  server.version = 2
  server.plan = stored({ ...PLAN, retirementAge: 62, endAge: 85 })
  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await save.getByTestId('fc-save').click()
  await save.getByTestId('fc-take').click()
  await expect(save.getByTestId('forecast-save-status')).toBeFocused()
  await save.getByRole('button', { name: '닫기' }).click()
  await expect(row(page, 'save')).toBeFocused()
  await settled(page)
  await expect(age).toHaveText('85세')
  expect(await inkColumns(page)).toEqual([])
})

for (const [width, size] of SIZES) {
  test(`writes today’s money after the title of the reading, or under it, at ${width} and text ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await gateway(page)
    await page.goto('/#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    await settled(page)
    const title = page.getByTestId('forecast-reading').locator('p').first()
    const [lineTop, unitTop, unitRight, right] = await title.evaluate((el) => {
      const unit = el.querySelector('.pfut__unit')!.getBoundingClientRect()
      const name = el.querySelector('.pfut__what')!.getClientRects()[0]!
      return [Math.round(name.top), Math.round(unit.top), unit.right, el.getBoundingClientRect().right]
    })
    if (size === '100%') expect(Math.abs(unitTop! - lineTop!)).toBeLessThan(4)
    else expect(unitTop!).toBeGreaterThan(lineTop! + 4)
    expect(unitRight!).toBeLessThanOrEqual(right! + 0.5)
  })
}

test('names the amounts of today without a particle', async ({ page }) => {
  await gateway(page)
  await open(page)
  await pressPlot(page, 0)
  await expect(page.getByTestId('forecast-reading').locator('p').first()).toContainText('지금 쓸 수 있는 자산')
})

for (const [width, size] of SIZES) {
  test(`keeps the reading one height for every age, at ${width} and text ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    // Amounts from a few hundred million won to tens of billions, or nothing.
    await gateway(page)
    await page.goto('/#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    await settled(page)
    const reading = page.getByTestId('forecast-reading')
    const seen = new Set<string>()
    const ages = new Set<string>()
    for (const share of [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.8]) {
      await pressPlot(page, share)
      ages.add((await reading.locator('b').textContent())!)
      seen.add(String((await reading.boundingBox())!.height))
    }
    expect(ages.size).toBeGreaterThan(5)
    expect([...seen]).toHaveLength(1)
    expect(await overflowOffenders(page)).toEqual([])
  })
}

for (const [width, size] of SIZES) {
  test(`sets the retirement age's name and its buttons ${size === '100%' ? 'in one row' : 'where there is room'}, at ${width} and text ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await gateway(page)
    await page.goto('/#/forecast')
    await page.addStyleTag({ content: `html { font-size: ${size} }` })
    await settled(page)
    const name = (await page.getByTestId('phone-age').locator('p b').boundingBox())!
    const down = (await page.getByTestId('phone-age-down').boundingBox())!
    if (size === '100%') expect(Math.abs(name.y + name.height / 2 - (down.y + down.height / 2))).toBeLessThan(2)
    else expect(name.y + name.height).toBeLessThanOrEqual(down.y)
  })
}

for (const width of [390, 320]) {
  test(`opens the first card's "?" as a sheet across the bottom of the window at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await gateway(page)
    await open(page)
    const mark = page.getByRole('button', { name: '은퇴 가능 시점 설명' })
    // Older iOS frames a fixed sheet by the nearest container, whatever today's engines do: none may stand around a "?".
    const framed = await page.evaluate(() =>
      [...document.querySelectorAll('.pfut .tip')].flatMap((tip) => {
        const out: string[] = []
        for (let node = tip.parentElement; node && !node.matches('.pfut'); node = node.parentElement)
          if (getComputedStyle(node).containerType !== 'normal') out.push(node.className)
        return out
      }),
    )
    expect(framed).toEqual([])
    await mark.focus()
    await page.keyboard.press('Enter')
    const sheet = page.locator('.tip__pop')
    await expect(sheet).toContainText('「없음」')
    const box = (await sheet.boundingBox())!
    expect([box.x, box.width, box.y + box.height]).toEqual([0, width, 844])
    await page.keyboard.press('Escape')
    await expect(mark).toBeFocused()
    await page.keyboard.press('Enter')
    await sheet.getByRole('button', { name: '닫기' }).click()
    await expect(mark).toBeFocused()
  })
}

test('turns a spinner, not a warning mark, while the saved plan is being read', async ({ page }) => {
  await gateway(page)
  let answer = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route('**/api/v1/life-plan*', async (route) => {
    await held
    await route.fallback()
  })
  await page.goto('/#/forecast')
  const none = page.getByTestId('phone-no-plan')
  await expect(none).toContainText('확인하는 중입니다.')
  await expect(none.locator('.pfut__spinner')).toBeVisible()
  await expect(none.locator('svg')).toHaveCount(0)
  answer()
  await settled(page)
})

test('makes the check the strong button after a save that had no answer', async ({ page }) => {
  await gateway(page)
  await open(page)
  await page.unroute('**/api/v1/life-plan*')
  await page.getByTestId('phone-age-up').click()
  await page.route('**/api/v1/life-plan*', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { version: 1, plan: stored(PLAN) } }) : route.abort()))
  await row(page, 'save').click()
  const save = page.getByTestId('phone-save')
  await save.getByTestId('fc-save').click()
  await expect(save.getByTestId('forecast-save-status')).toContainText('다시 확인', { timeout: 20_000 })
  await expect(save.getByTestId('fc-recheck')).toHaveClass(/pbtn--primary/)
  await expect(save.getByTestId('fc-save')).not.toHaveClass(/pbtn--primary/)
})
