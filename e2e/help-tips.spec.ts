// The "?" on the home, rebalance, log, lab and settings screens (#42): the explanations are hidden until the "?" is pressed,
// facts and warnings stay on the screen, and the shared HelpTip behaves the same everywhere (keyboard, Esc, focus back, one open).
// Account screens run against the fake gateway (synthetic examples); the lab against the synthetic dataset.

import type { Locator, Page } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway, withSell } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test, goTab } from './fixtures'
import { fifteenAssets } from './fixtures/fifteen-assets'
import { overflowOffenders } from './overflow'
import { RESUME_ON_MAC } from '../src/features/account/haltMessage'
import { REASON_IS_IN_THE_RESULT_LINE } from '../src/components/resultLine'
import { count, placeWordsIn } from '../src/test-support/screenText'

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

async function start(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash || '#/lab'}`)
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
}

async function openTab(page: Page, id: 'home' | 'rebalance' | 'log'): Promise<void> {
  await goTab(page, id)
}

const pop = (page: Page): Locator => page.locator('.tip__pop')

/**
 * Presses a "?" by its accessible name and checks what opens: the text, that it sits inside the screen, that Esc closes it and gives
 * the focus back to the "?". Leaves the page as it found it.
 */
async function opens(page: Page, name: string, text: string | RegExp): Promise<void> {
  const tip = page.getByRole('button', { name, exact: true })
  await tip.scrollIntoViewIfNeeded()
  await expect(tip, name).toHaveAttribute('aria-expanded', 'false')
  await tip.click()
  await expect(pop(page), name).toBeVisible()
  await expect(pop(page), name).toContainText(text)
  const width = page.viewportSize()!.width
  const box = (await pop(page).boundingBox())!
  expect(box.x, name).toBeGreaterThanOrEqual(-0.5)
  expect(box.x + box.width, name).toBeLessThanOrEqual(width + 0.5)
  await page.keyboard.press('Escape')
  await expect(pop(page), name).toHaveCount(0)
  await expect(tip, name).toBeFocused()
}

/** The text is not drawn anywhere on the screen while every "?" is closed. */
async function hidden(page: Page, ...texts: string[]): Promise<void> {
  await expect(pop(page)).toHaveCount(0)
  for (const text of texts) await expect(page.locator('body'), text).not.toContainText(text)
}

const WIDTHS = [
  { name: 'phone 402', width: 402, height: 874 },
  { name: 'tablet 820', width: 820, height: 1000 },
  { name: 'desktop 1440', width: 1440, height: 900 },
]

for (const { name, width, height } of WIDTHS) {
  // A phone draws its own home in place of the home and rebalance screens (e2e/phone-home.spec.ts, phone-menu.spec.ts).
  if (width >= 768) test.describe(`home, ${name}`, () => {
    test.use({ viewport: { width, height } })

    test('keeps the facts and the warnings on the screen and opens the explanations from "?"', async ({ page }) => {
      const gw = freshGateway()
      gw.plan = clone(examples.plansNone)
      const base = gw.account.positions[0]
      gw.account.positions = [base, { ...base, symbol: 'CCC', band: 'untracked', targetPct: 0, lowerPct: 0, upperPct: 0, weightPct: 0 }]
      await start(page, gw)
      await openTab(page, 'home')
      await expect(page.getByTestId('home')).toBeVisible()

      // Facts: the state, the figures and when they were read, the ledger, the waiting target change.
      await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
      await expect(page.getByTestId('home-total')).toContainText(/기준\s*\(한국 시간\)/)
      await expect(page.getByTestId('home-ledger')).toBeVisible()
      await expect(page.getByTestId('target-pending')).toContainText('목표 변경이 대기 중입니다')
      await expect(page.getByTestId('position-row').nth(1)).toContainText('목표 밖 보유')

      await hidden(page, '계획은 이 종목을 사거나 팔지 않습니다')
      await opens(page, 'CCC 목표 밖 보유 설명', '계획은 이 종목을 사거나 팔지 않습니다')
      expect(await overflowOffenders(page)).toEqual([])
    })

    test('an executing plan says the fact and opens how it ends from the "?"', async ({ page }) => {
      const gw = freshGateway()
      gw.plan.plan.state = 'EXECUTING'
      for (const leg of gw.plan.plan.legs) leg.match = 'matched'
      await start(page, gw)
      await openTab(page, 'home')
      await expect(page.getByTestId('home-status')).toContainText('모든 다리가 묶였습니다.')
      await hidden(page, '그동안 새 계획은 나오지 않습니다')
      await opens(page, '실행 중 설명', '그동안 새 계획은 나오지 않습니다')
    })

    test('a halt keeps its words on the screen, the warning that asks for something above all', async ({ page }) => {
      const gw = freshGateway()
      await start(page, gw)
      await openTab(page, 'home')
      await page.getByTestId('halt-button').click()
      // The confirmation asks a question: it is not an explanation.
      await expect(page.getByRole('group', { name: '주문 정지 확인' })).toContainText('주문을 정지할까요? 새 계획을 내지 않습니다.')
      // What is left standing is said before the press, as on the phone.
      await expect(page.getByRole('group', { name: '주문 정지 확인' })).toContainText(`이미 낸 주문은 토스에 그대로 남습니다. ${RESUME_ON_MAC}`)
      await page.getByTestId('halt-confirm').click()
      await expect(page.getByTestId('halted-note')).toContainText('“평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다.')
      await expect(page.getByTestId('home-status')).toContainText(`새 계획을 내지 않습니다. ${RESUME_ON_MAC}`)
      await expect(page.getByTestId('home-total')).toContainText('마지막으로 읽은 값')
      // The one sentence is said once on the whole screen, not again in the note (#47).
      expect(count(await page.getByTestId('home').innerText(), RESUME_ON_MAC)).toBe(1)
    })

    test('the target window opens its how-it-works text from a "?", and Esc closes only the "?"', async ({ page }) => {
      const gw = freshGateway()
      await start(page, gw)
      await openTab(page, 'home')
      await page.getByTestId('target-open').click()
      const dialog = page.getByTestId('target-dialog')
      await expect(dialog.getByTestId('target-from-current')).toContainText('지금 적용 중인 목표로 채웠습니다.')
      await expect(dialog.getByTestId('target-sum')).toBeVisible()
      // What the owner is asked to do with the filled-in values stays; how the proposal works opens from the "?".
      await expect(dialog.getByTestId('target-from-current')).toContainText('상하한을 비우면 밴드 폭을 씁니다')
      await hidden(page, '제안할 때마다 패스키 확인이 한 번 더 필요합니다')
      await opens(page, '목표 변경 설명', '제안할 때마다 패스키 확인이 한 번 더 필요합니다')
      // Esc went to the "?" and left the window open.
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).not.toBeVisible()
    })
  })

  if (width >= 768) test.describe(`rebalance, ${name}`, () => {
    test.use({ viewport: { width, height } })
    // Before the example plan's cutoff: after it the steps to place the plan are not shown (e2e/rebalance-placing.spec.ts).
    test.beforeEach(({ page }) => page.clock.setFixedTime(new Date('2000-01-03T16:00:00.000Z')))

    test('a funded plan opens the weights, the steps after placing, the cutoff and the skipping notes from "?"', async ({ page }) => {
      const gw = freshGateway()
      gw.plan.plan.funded = true
      gw.plan.plan.dollars = { ...gw.plan.plan.dollars, shortUsd: '0.00' }
      await start(page, gw)
      await openTab(page, 'rebalance')
      const manual = page.getByTestId('manual-guide')
      await expect(manual).toContainText('이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다.')
      await expect(manual).toContainText('컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다.')
      await expect(page.getByTestId('plan')).toContainText('컷오프')
      await hidden(page, '분모가 달라', '“묶임”으로 바뀝니다', '같은 이유와 같은 이탈 종목이면', '조기 마감일은')
      await opens(page, '변경 후 비중 설명', '분모가 달라')
      await opens(page, '낸 뒤에 일어나는 일 설명', '“묶임”으로 바뀝니다')
      await opens(page, '컷오프 설명', '조기 마감일은')
      await opens(page, '건너뛰기 설명', '같은 이유와 같은 이탈 종목이면')
      await opens(page, '추가 자금 계산 설명', '부족분 우선(shortfall)')
      expect(await overflowOffenders(page)).toEqual([])
    })

    test('an unfunded plan keeps its warning, both ways out and the placing instructions on the screen', async ({ page }) => {
      const gw = withSell()
      await start(page, gw)
      await openTab(page, 'rebalance')
      await expect(page.getByTestId('leg-unfunded')).toContainText('지금 내지 않음')
      await expect(page.getByTestId('plan-funding')).toContainText('달러 부족')
      await expect(page.getByTestId('plan-funding')).toContainText('환전하기')
      await expect(page.getByTestId('plan-funding')).toContainText('매도만 먼저')
      await expect(page.getByTestId('manual-unfunded')).toContainText('아직 내지 않습니다')
      // The steps after placing do not apply to an unfunded plan: no "?" for them.
      await expect(page.getByRole('button', { name: '낸 뒤에 일어나는 일 설명' })).toHaveCount(0)
    })

    test('an executing plan says the fact and opens the cutoff and the ending from the "?" beside its state', async ({ page }) => {
      const gw = freshGateway()
      gw.plan.plan.state = 'EXECUTING'
      gw.plan.plan.funded = true
      for (const leg of gw.plan.plan.legs) leg.match = 'matched'
      await start(page, gw)
      await openTab(page, 'rebalance')
      await expect(page.getByTestId('plan-executing')).toContainText('모든 다리가 묶였습니다.')
      await hidden(page, '체결되지 않거나 일부만 체결된 채 끝나면 만료됩니다')
      await opens(page, '실행 중 설명', '체결되지 않거나 일부만 체결된 채 끝나면 만료됩니다')
    })

    test('with no plan the fact stays and when plans come opens from the "?"; an amount that buys nothing opens its reason', async ({ page }) => {
      const gw = freshGateway()
      gw.plan = clone(examples.plansNone)
      gw.contribution = { ...gw.contribution, legs: [], leftUsd: '3.00' }
      await start(page, gw)
      await openTab(page, 'rebalance')
      await expect(page.getByTestId('no-plan')).toContainText('지금 검토할 계획이 없습니다.')
      await expect(page.getByTestId('contribution-form')).toContainText('주문을 내지는 않습니다.')
      await hidden(page, '장이 열려 있는 동안 계획이 나옵니다', '넣을 달러로 무엇을 몇 주 살지')
      await opens(page, '계획이 나오는 때 설명', '장이 열려 있는 동안 계획이 나옵니다')
      await opens(page, '추가 자금 계산 설명', '넣을 달러로 무엇을 몇 주 살지')
      await page.getByTestId('contribution-usd').fill('3')
      await page.getByTestId('contribution-submit').click()
      await expect(page.getByTestId('contribution-result')).toContainText('이 금액으로 살 수 있는 주문이 없습니다.')
      await expect(page.getByTestId('contribution-result')).toContainText('남는 돈')
      await opens(page, '주문이 없는 이유 설명', '한 주 값과 수수료에 못 미치거나')
    })

    test('a halt keeps the reference-only warning on the screen', async ({ page }) => {
      const gw = freshGateway()
      setHalted(gw)
      await start(page, gw)
      await openTab(page, 'rebalance')
      await expect(page.getByTestId('rebalance-halted')).toContainText(`화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다. ${RESUME_ON_MAC}`)
    })
  })

  test.describe(`log, ${name}`, () => {
    test.use({ viewport: { width, height } })

    test('the averages and their sign open from the "?"; the figures and the ledger stay', async ({ page }) => {
      const gw = freshGateway()
      gw.fills = { count: 3, since: '2000-01-03', meanDiffPct: 0.12, assumedSlipPct: 1 }
      await start(page, gw)
      await openTab(page, 'log')
      await expect(page.getByTestId('fills-summary')).toContainText('+0.12%')
      await expect(page.getByTestId('ledger-state')).toContainText('마지막 대사')
      await hidden(page, '거래 비용 가정이 낙관적이라는 뜻입니다')
      await opens(page, '체결과 시뮬레이션 가정 설명', '거래 비용 가정이 낙관적이라는 뜻입니다')
      // The fill rows sit below this card in one column and beside it from 1440 (#40), so the note names their card, not a
      // direction (#44).
      await page.getByRole('button', { name: '체결과 시뮬레이션 가정 설명', exact: true }).click()
      await expect(pop(page)).toContainText('“사건” 목록의 체결 줄도 같은 부호입니다')
      await expect(pop(page)).not.toContainText(/아래|위의|왼쪽|오른쪽/)
      await expect(page.getByTestId('log-entries').locator('.acct-card__title')).toHaveText('사건')
      await page.keyboard.press('Escape')
      expect(await overflowOffenders(page)).toEqual([])
    })

    test('without fills it says so, and when they appear opens from the "?"', async ({ page }) => {
      const gw = freshGateway()
      await start(page, gw)
      await openTab(page, 'log')
      await expect(page.getByTestId('fills-summary')).toContainText('체결 기록이 아직 없습니다.')
      await hidden(page, '대사가 끝나면 여기에 쌓입니다')
      await opens(page, '체결 기록 설명', '대사가 끝나면 여기에 쌓입니다')
    })
  })
}

test.describe('the shared "?" on the account screens', () => {
  test('the mark is 16px and takes the press in a 44px area on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 })
    await start(page, freshGateway())
    await openTab(page, 'home')
    await page.getByTestId('plan-open').click()
    // The press goes to a place on the screen, so the sheet must have finished rising before the mark is measured.
    await page.getByTestId('plan-sheet').evaluate((sheet) => Promise.all(sheet.getAnimations().map((rise) => rise.finished)))
    const tip = page.getByRole('button', { name: '변경 후 비중 설명', exact: true })
    await tip.scrollIntoViewIfNeeded()
    const box = (await tip.boundingBox())!
    expect(box.width).toBe(16)
    // 12px beyond the mark, on its side, still opens it (the 44px area reaches 14px).
    await page.mouse.click(box.x + box.width + 12, box.y + 8)
    await expect(pop(page)).toBeVisible()
    // A phone gets a sheet with a 닫기 button.
    expect((await pop(page).getByRole('button', { name: '닫기' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })

  test('only one is open at a time, a press outside closes it, and the keyboard opens it', async ({ page }) => {
    const gw = freshGateway()
    gw.plan.plan.funded = true
    gw.plan.plan.dollars = { ...gw.plan.plan.dollars, shortUsd: '0.00' }
    await page.setViewportSize({ width: 1440, height: 900 })
    await start(page, gw)
    await openTab(page, 'rebalance')
    const first = page.getByRole('button', { name: '변경 후 비중 설명', exact: true })
    const second = page.getByRole('button', { name: '건너뛰기 설명', exact: true })
    await first.focus()
    await page.keyboard.press('Enter')
    await expect(pop(page)).toHaveCount(1)
    await expect(pop(page)).toContainText('분모가 달라')
    await second.click()
    await expect(pop(page)).toHaveCount(1)
    await expect(pop(page)).toContainText('같은 이유와 같은 이탈 종목이면')
    await page.mouse.click(5, 5)
    await expect(pop(page)).toHaveCount(0)
    expect(callsTo(gw, 'POST', '/api/v1/skip')).toEqual([])
  })

  test('a "?" in the push row is shown only while notifications are on', async ({ page }) => {
    await page.addInitScript(() => {
      let permission = 'default'
      Object.defineProperty(Notification, 'permission', { get: () => permission })
      Notification.requestPermission = async () => {
        permission = 'granted'
        return 'granted'
      }
      let current: PushSubscription | null = null
      PushManager.prototype.getSubscription = async () => current
      PushManager.prototype.subscribe = async () => {
        const json = { endpoint: 'https://push.test/endpoint', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }
        current = { endpoint: json.endpoint, toJSON: () => json } as unknown as PushSubscription
        return current
      }
    })
    const gw = freshGateway()
    gw.pushKey = btoa(String.fromCharCode(4, ...Array.from({ length: 64 }, (_, i) => i + 1)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    await start(page, gw)
    await openTab(page, 'home')
    await expect(page.getByTestId('push-state')).toContainText('꺼짐')
    await expect(page.getByRole('button', { name: '알림 끄기 설명' })).toHaveCount(0)
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-state')).toContainText('켜짐')
    await hidden(page, '끄려면 기기 설정에서 이 앱의 알림을 끄세요')
    await opens(page, '알림 끄기 설명', '끄려면 기기 설정에서 이 앱의 알림을 끄세요')
  })
})

// ------------------------------------------------------------------------------------------------------------- the lab and settings

async function openLab(page: Page): Promise<void> {
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
}

async function openPanel(page: Page, key: 'comp' | 'cond' | 'exp' | 'res'): Promise<void> {
  const button = page.locator(`.panelbar [data-p="${key}"]`)
  if (await button.isVisible()) await button.click()
}

test('the stale-data help mark takes the press in its 44px area on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 402, height: 874 })
  await page.clock.setFixedTime(new Date('2026-11-09T00:00:00Z'))
  await openLab(page)
  const tip = page.getByRole('button', { name: '굳은 데이터 설명', exact: true })
  await tip.scrollIntoViewIfNeeded()
  const box = (await tip.boundingBox())!
  expect(box.width).toBe(16)
  const centerX = box.x + box.width / 2
  const centerY = box.y + box.height / 2
  const dialog = page.getByRole('dialog', { name: '굳은 데이터', exact: true })
  for (const [dx, dy] of [[-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]] as const) {
    await page.mouse.click(centerX + dx, centerY + dy)
    await expect(dialog, `press at offset ${dx}, ${dy}`).toBeVisible()
    await dialog.getByRole('button', { name: '닫기' }).click()
  }
})

// Below 768 the lab is the phone's (#161): its "?" are checked in phone-lab-past.spec.ts.
for (const { name, width, height } of WIDTHS.filter((w) => w.width >= 768)) {
  test.describe(`lab, ${name}`, () => {
    test.use({ viewport: { width, height } })

    test('the conditions panel opens its explanations from "?" and keeps the facts', async ({ page }) => {
      await openLab(page)
      await openPanel(page, 'cond')
      // Facts: the arithmetic of the conversion, the tax and cost sentence (a disclosure the contract asks for), the amounts as read.
      await expect(page.getByTestId('conversion')).toContainText('환율')
      await expect(page.getByTestId('options-panel')).toContainText('거래비용 0으로 계산합니다.')
      await expect(page.getByTestId('options-panel')).toContainText('세금은 제외했습니다.')
      await hidden(page, '시작일 환율로 고정해 원화로 바꿔 보여 줍니다', '“적립식 요약”이 결과에 생깁니다', '실행 시점:')
      await opens(page, '환율 변동 반영 설명', '시작일 환율로 고정해 원화로 바꿔 보여 줍니다')
      await opens(page, '월 납입금 설명', '“적립식 요약”이 결과에 생깁니다')
      await opens(page, '리밸런싱 설명', /실행 시점: .*\n?.*비용 반영:/s)

      // The note of a switch appears with the state it explains, and as a "?".
      await page.locator('label.switch', { hasText: '분배금 재투자' }).click()
      await hidden(page, '수익률 0인 현금으로 쌓였다가 리밸런싱 때 편입됩니다')
      await opens(page, '분배금 재투자 설명', '수익률 0인 현금으로 쌓였다가 리밸런싱 때 편입됩니다')
      await page.locator('label.switch', { hasText: '실질 수익률' }).click()
      await opens(page, '실질 수익률 설명', '원화 표시에서도 물가는 미국 기준입니다')

      // Korea's estimate is shown as an estimate before anything else: that sentence is not an explanation to hide.
      await page.getByTestId('tax-mode').selectOption('korea')
      await expect(page.getByTestId('options-panel')).toContainText('한국 세제는 추정입니다.')
      expect(await overflowOffenders(page)).toEqual([])
    })

    test('a monthly amount makes the contributions summary, whose reading is behind a "?"', async ({ page }) => {
      await openLab(page)
      await openPanel(page, 'cond')
      await page.getByTestId('monthly-amount').fill('100000')
      await page.keyboard.press('Tab')
      await expect(page.getByRole('button', { name: '월 납입금 설명' })).toHaveCount(0)
      await openPanel(page, 'res')
      await expect(page.getByTestId('dca-summary')).toBeVisible()
      await hidden(page, 'MWR은 언제 얼마를 넣었는지까지 반영한')
      await opens(page, '적립식 요약 설명', 'MWR은 언제 얼마를 넣었는지까지 반영한')
    })

    test('the results panel opens the readings of the contribution table, the reliability panel and the exports from "?"', async ({ page }) => {
      await openLab(page)
      await openPanel(page, 'res')
      await expect(page.getByTestId('kpi-cards')).toBeVisible()
      // The table's caption stays for a screen reader (visually hidden); on the screen the sentence is behind the "?".
      await expect(page.getByTestId('contribution-table').locator('caption')).toHaveClass(/visually-hidden/)
      await hidden(page, '소수 첫째 자리까지 반올림하므로 합이 100%에서', '엑셀에서 한글이 깨지지 않도록')
      await opens(page, '자산별 수익 기여 설명', '일별 손익의 합으로 계산하며 비용과 세금은 빼기 전입니다')
      // The reliability panel's lead asks the reader to act on the trust of the numbers: it stays on the screen.
      await expect(page.getByTestId('reliability-panel')).toContainText('숫자를 읽기 전에 확인하세요')
      await opens(page, '데이터 수준별 비율 설명', '소수 첫째 자리까지 반올림하므로 합이 100%에서')
      await opens(page, '종목별 데이터 수준 타임라인 설명', '삼각형 표시는 출처가 주의를 적어 둔 구간')
      await opens(page, '구간별 출처와 주석 설명', '주석은 데이터 파일에 적힌 그대로입니다')
      await opens(page, '결과 파일(CSV) 설명', '엑셀에서 한글이 깨지지 않도록')
      await opens(page, '결과 요약 파일 설명', '포트폴리오마다 한 줄')
      await opens(page, '설정 저장과 공유 설명', '이 브라우저에 자동으로 저장됩니다')
      // The facts of the reliability panel stay: the shares, the checks.
      await expect(page.getByTestId('reliability-panel')).toBeVisible()
      await expect(page.locator('.level-legend__name').first()).toBeVisible()
      // What a level means includes its limits ("실제 상품의 성과가 아닙니다"): that stays on the screen.
      await expect(page.locator('.level-legend__meaning').first()).toBeVisible()
    })

    test('the detail charts open how to read them from the "?" beside the title; the pinned display keeps its disclosure', async ({ page }) => {
      await openLab(page)
      await openPanel(page, 'res')
      await expect(page.getByTestId('dashboard')).toBeVisible()
      for (const [chart, text] of [
        ['연도별 수익률', '달력연도별 수익률입니다'],
        ['수익률 대 위험', '왼쪽 위일수록 위험은 작고 수익은 큽니다'],
        ['이동 수익률과 변동성', '언제 시작했느냐에 따라 결과가 크게 달라집니다'],
        ['월간 수익률', '세로는 연도, 가로는 1월부터 12월입니다'],
        ['자산 상관관계', '1에 가까울수록 같이 움직이고'],
        ['비중 변동', '시간에 따라 실제로 들고 있는 비중입니다'],
      ] as const) {
        await hidden(page, text)
        await opens(page, `${chart} 설명`, text)
      }
      // The portfolio shown now is a fact about what is drawn.
      await expect(page.getByTestId('chart-monthly')).toContainText('지금 보여 주는 포트폴리오:')
      await expect(page.getByTestId('chart-weights')).toContainText('지금 보여 주는 포트폴리오:')
      // The pinned display's two charts keep their disclosure and get no "?".
      await expect(page.getByRole('button', { name: '누적 자산 성장 설명' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '낙폭 설명' })).toHaveCount(0)
    })

    test('the exploration panel opens what it does from a "?" and keeps its limits and plan on the screen', async ({ page }) => {
      await openLab(page)
      await openPanel(page, 'exp')
      await expect(page.getByTestId('explore-plan')).toContainText('후보')
      await hidden(page, '최고안 하나를 내지 않고')
      await opens(page, '탐색 설명', '최고안 하나를 내지 않고')
    })

    test('the korea tax estimate keeps its estimate sentence, the withholding limit and the assumptions, and opens the readings from "?"', async ({ page }) => {
      await openLab(page)
      await openPanel(page, 'cond')
      await page.getByTestId('tax-mode').selectOption('korea')
      await openPanel(page, 'res')
      await expect(page.getByTestId('tax-estimate')).toBeVisible()
      await expect(page.getByTestId('tax-badge')).toContainText('추정')
      await expect(page.getByTestId('tax-lead')).toContainText('추정입니다.')
      await expect(page.getByTestId('tax-withholding-note')).toBeVisible()
      await expect(page.getByTestId('tax-assumptions').locator('li')).not.toHaveCount(0)
      await expect(page.getByTestId('tax-estimate')).toContainText('물가 보정(실질)도 하지 않습니다.')
      await hidden(page, '세금이 음수인 칸은 환급입니다', '선입선출은 같은 거래를 다시 계산한 참고 값입니다')
      await page.getByRole('button', { name: '세금 추정 설명' }).click()
      await expect(pop(page)).toContainText('세금이 음수인 칸은 환급입니다')
      await expect(pop(page)).toContainText('선입선출은 같은 거래를 다시 계산한 참고 값입니다')
      await page.keyboard.press('Escape')
    })
  })
}

test.describe('settings', () => {
  for (const { name, width, height } of WIDTHS) {
    test(`the theme note opens from a "?", and Esc closes only the "?" first, ${name}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await openLab(page)
      // A phone opens the settings from the account screens' links.
      if (width < 768) {
        await openTab(page, 'home')
        await page.getByTestId('phone-menu-open').click()
        await page.getByTestId('phone-menu-settings').getByRole('button').click()
      } else await page.getByTestId('open-settings').click()
      const settings = page.getByTestId(width < 768 ? 'menu-settings-screen' : 'settings')
      await expect(settings).toBeVisible()
      // The data line is a fact and stays.
      await expect(settings.getByTestId('data-freshness')).toBeVisible()
      await hidden(page, '결과 화면부는 어느 쪽이든 어둡게 둡니다')
      await opens(page, '화면 테마 설명', '결과 화면부는 어느 쪽이든 어둡게 둡니다')
      await expect(settings).toBeVisible()
      // With nothing open, Esc closes the window as before.
      await page.keyboard.press('Escape')
      await expect(settings).not.toBeVisible()
    })
  }
})

// #46: Home points at what is on the screen by its visible name, never by a place ("above", "below"): from 1440 the cards sit in two
// columns, so a place can be wrong. The named things exist on the screen at both sides of the 1440 switch.
test.describe('Home names what it points at, at 1439 and 1440', () => {
  for (const width of [1439, 1440]) {
    test.describe(`${width}`, () => {
      test.use({ viewport: { width, height: 1200 } })
      test('while the plan is not known, the retry is the error message\'s own "다시 시도" button', async ({ page }) => {
        const gw = freshGateway()
        gw.force.set('GET /api/v1/plans/current', { status: 502 })
        await start(page, gw)
        await openTab(page, 'home')
        const status = page.getByTestId('home-status')
        await expect(status).toContainText('확인하는 중')
        await expect(status).toContainText('읽지 못했다면 오류 메시지의 “다시 시도” 버튼을 누르세요.')
        expect(placeWordsIn(await status.innerText())).toEqual([])
        const error = page.getByTestId('gateway-error')
        await expect(error).toBeVisible()
        await expect(error.getByRole('button', { name: '다시 시도' })).toBeVisible()
      })

      // The note names the three cards only when the account was read, since only then are they drawn (#47). It stays on the screen
      // (no "?") in all three cases, and the one sentence about resuming is not repeated in it.
      for (const account of ['read', 'loading', 'failed'] as const) {
        test(`a halt with the account ${account} names only cards that are on the screen`, async ({ page }) => {
          const gw = freshGateway()
          setHalted(gw)
          if (account === 'failed') gw.force.set('GET /api/v1/account', { status: 502 })
          await start(page, gw)
          // An answer that never comes keeps the account "being read".
          if (account === 'loading') await page.route('**/api/v1/account', () => new Promise<void>(() => {}))
          await openTab(page, 'home')
          const note = page.getByTestId('halted-note')
          await expect(note).toBeVisible()
          await expect(note).toContainText('폰이나 Mac에서 정지함')
          await expect(page.locator('.tip__pop')).toHaveCount(0)
          expect(placeWordsIn(await note.innerText())).toEqual([])
          const home = page.getByTestId('home')
          expect(count(await home.innerText(), RESUME_ON_MAC)).toBe(1)
          if (account === 'read') {
            await expect(note).toContainText('“평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다.')
            await expect(page.getByTestId('home-total').getByText('평가액', { exact: true })).toBeVisible()
            await expect(home.getByRole('heading', { name: '평가액 추이' })).toBeVisible()
            await expect(home.getByRole('heading', { name: '비중과 밴드' })).toBeVisible()
          } else {
            if (account === 'loading') await expect(home).toContainText('계좌을(를) 읽는 중입니다.')
            else await expect(page.getByTestId('gateway-error').first()).toBeVisible()
            await expect(note).not.toContainText('평가액')
            await expect(note).not.toContainText('비중과 밴드')
            await expect(page.getByTestId('home-total')).toHaveCount(0)
          }
          expect(await overflowOffenders(page)).toEqual([])
        })
      }
    })
  }
})

// #49: the sentences of the other screens name what they point at by its visible title, button or label, never by a place ("above",
// "below"): from 1440 the cards sit in two columns, so a place can be wrong. The named thing is on the screen at both sides of the switch.
test.describe('The other screens name what they point at, at 1439 and 1440', () => {
  for (const width of [1439, 1440]) {
    test.describe(`${width}`, () => {
      test.use({ viewport: { width, height: 1400 } })

      // The rebalance halt note says the plan is from before the halt only when a plan is drawn, and says it once.
      for (const state of ['a plan', 'no plan', 'a plan that could not be read'] as const) {
        test(`the rebalance halt note with ${state} names no place and points only at a plan that is drawn`, async ({ page }) => {
          const gw = freshGateway()
          setHalted(gw)
          if (state === 'no plan') gw.plan = clone(examples.plansNone)
          if (state === 'a plan that could not be read') gw.force.set('GET /api/v1/plans/current', { status: 502 })
          await start(page, gw)
          await openTab(page, 'rebalance')
          const note = page.getByTestId('rebalance-halted')
          await expect(note).toBeVisible()
          await expect(page.locator('.tip__pop')).toHaveCount(0)
          expect(placeWordsIn(await note.innerText())).toEqual([])
          expect(count(await page.getByTestId('rebalance').innerText(), RESUME_ON_MAC)).toBe(1)
          if (state === 'a plan') {
            await expect(note).toContainText('화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다.')
            await expect(page.getByTestId('plan')).toBeVisible()
          } else {
            await expect(note).not.toContainText('계획')
            await expect(page.getByTestId(state === 'no plan' ? 'no-plan' : 'gateway-error').first()).toBeVisible()
          }
        })
      }

      test('the market detail chart says its period buttons only zoom, and the table names the summary\'s periods by their letters', async ({ page }) => {
        // The chart's period buttons are “전체” and the windows of history (2000–2002, 2008–2009, 2020, 2022): a series that covers one window has them, and the sentence names them by “전체”.
        await page.goto('/#/market')
        await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
        await page.getByTestId('market-row-KOSPI').click()
        const chart = page.getByTestId('market-detail-chart')
        await expect(chart.locator('canvas').first()).toBeVisible({ timeout: 20_000 })
        const chartButtons = chart.getByRole('group', { name: '기간 확대' })
        await expect(chartButtons.locator('.segmented__item').nth(1)).toBeVisible()
        await expect(chartButtons.getByText('전체', { exact: true })).toBeVisible()
        await opens(page, '코스피 종가 설명', '차트의 “전체” 같은 기간 버튼은 확대만 합니다')
        await page.getByRole('button', { name: '코스피 종가 설명', exact: true }).click()
        expect(placeWordsIn(await pop(page).innerText())).toEqual([])
        await page.keyboard.press('Escape')
        // The market table's "?" names the summary's period choice by the term and the letters on it. The table's own column heads carry the same letters, so the term is what tells them apart; the chart's buttons are “전체” and years.
        await page.getByRole('button', { name: '자산별 표 설명', exact: true }).click()
        await expect(pop(page)).toContainText('시장 요약의 기간 “1일”·“1주”·“1개월”·“3개월”·“올해”·“1년” 중 하나를 고르면 이 표도')
        await expect(pop(page)).not.toContainText('가격·금리 요약')
        expect(placeWordsIn(await pop(page).innerText())).toEqual([])
        const chips = page.getByRole('region', { name: '시장 요약' }).getByRole('radiogroup', { name: '기간' }).getByRole('radio')
        await expect(chips).toHaveText(['1일', '1주', '1개월', '3개월', '올해', '1년'])
        await expect(chips.first()).toBeVisible()
        await expect(chips.last()).toBeVisible()
      })

      test('a series that covers none of those windows has no period buttons, and its chart does not mention them', async ({ page }) => {
        await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets: fifteenAssets() } }))
        await page.goto('/#/market')
        await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
        await page.getByTestId('market-row-SP500').click()
        const chart = page.getByTestId('market-detail-chart')
        await expect(chart.locator('canvas').first()).toBeVisible({ timeout: 20_000 })
        await expect(chart.getByRole('group', { name: '기간 확대' })).toHaveCount(0)
        await opens(page, 'S&P500 종가 설명', '이 자산의 시장 시계열 전체')
        await page.getByRole('button', { name: 'S&P500 종가 설명', exact: true }).click()
        await expect(pop(page)).not.toContainText('기간 버튼')
      })

      test('an empty portfolio and an empty list name the search box and the add select by what they show', async ({ page }) => {
        await openLab(page)
        await openPanel(page, 'comp')
        const card = page.locator('.card').first()
        const removers = card.getByRole('button', { name: /빼기$/ })
        while ((await removers.count()) > 0) await removers.first().click()
        const note = card.getByText('칸에서 종목을 추가하세요.')
        await expect(note).toBeVisible()
        expect(placeWordsIn(await note.innerText())).toEqual([])
        const search = card.getByTestId('asset-search')
        await expect(search).toBeVisible()
        await expect(note).toContainText(`“${await search.getAttribute('placeholder')}”`)

        const delete_ = page.getByTestId('delete-portfolio')
        while ((await delete_.count()) > 0) await delete_.first().click()
        const empty = page.locator('.rack__empty')
        await expect(empty).toContainText('“포트폴리오 추가”에서 프리셋을 고르거나 “빈 포트폴리오”를 고르세요.')
        expect(placeWordsIn(await empty.innerText())).toEqual([])
        // The select shows the name the sentence gives, and offers the blank portfolio it names.
        const add = page.getByTestId('add-portfolio')
        await expect(add).toBeVisible()
        await expect(add.locator('option').first()).toHaveText('포트폴리오 추가')
        await expect(add.locator('option', { hasText: '빈 포트폴리오' })).toHaveCount(1)
      })

      test('with nothing calculated, the charts and the results card say where the reason is by the words it starts with', async ({ page }) => {
        await openLab(page)
        await openPanel(page, 'comp')
        const delete_ = page.getByTestId('delete-portfolio')
        while ((await delete_.count()) > 0) await delete_.first().click()
        await openPanel(page, 'res')
        // The reliability line is the thing the sentences name: it starts with the words they quote.
        await expect(page.getByTestId('reliability-line')).toContainText('결과가 없습니다.')
        const kpi = page.getByTestId('results').getByTestId('kpi-empty')
        await expect(kpi).toBeVisible()
        expect(placeWordsIn(await kpi.innerText())).toEqual([])
        // The charts say nothing; the results say it once for all of them (#53, e2e/lab-empty-once.spec.ts), not by a name the
        // screen does not have ("실행 상태 안내").
        await expect(page.getByTestId('chart-weights')).not.toContainText(REASON_IS_IN_THE_RESULT_LINE)
        await expect(page.getByTestId('dashboard-empty')).toContainText(REASON_IS_IN_THE_RESULT_LINE)
        await expect(page.getByTestId('results')).not.toContainText('실행 상태 안내')
        const empties = page.getByText(REASON_IS_IN_THE_RESULT_LINE)
        await expect(empties).toHaveCount(1)
        for (const text of await empties.allInnerTexts()) expect(placeWordsIn(text)).toEqual([])
      })

      test('the sources and sensitivity headings the reliability panel names are on the screen', async ({ page }) => {
        await openLab(page)
        await openPanel(page, 'comp')
        const card = page.locator('.card').first()
        await card.getByTestId('asset-search').fill('SCHD')
        await page.getByRole('option').filter({ hasText: 'SCHD' }).first().dispatchEvent('mousedown')
        const fill = card.getByTestId('fill-remainder')
        if (await fill.isVisible()) await fill.click()
        await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 20_000 })
        await openPanel(page, 'res')
        const panel = page.getByTestId('reliability-panel')
        await expect(panel.getByRole('heading', { name: '구간별 출처와 주석' })).toBeVisible()
        await expect(panel.getByRole('heading', { name: '대체지표 민감도: SCHD와 SCHD_ALT_DVY' })).toBeVisible()
        await opens(page, '종목별 데이터 수준 타임라인 설명', '“구간별 출처와 주석”에 그대로 있습니다')
        const notice = page.getByTestId('notice-SCHD')
        await expect(notice).toContainText('“대체지표 민감도: SCHD와 SCHD_ALT_DVY”에서 다른 대체지표로')
        expect(placeWordsIn(await notice.innerText())).toEqual([])
      })

      test('a share link that could not be copied names the box that shows the address', async ({ page }) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true })
        })
        await openLab(page)
        await openPanel(page, 'res')
        await page.getByTestId('share-link').scrollIntoViewIfNeeded()
        await page.getByTestId('share-link').click()
        const transfer = page.getByTestId('config-transfer')
        await expect(transfer).toContainText('클립보드에 복사하지 못했습니다. “공유 링크” 칸의 주소를 직접 복사하세요.')
        expect(placeWordsIn(await transfer.innerText())).toEqual([])
        // The box shows the name the message gives and holds the address.
        await expect(transfer.locator('.config-transfer__url-label')).toHaveText('공유 링크')
        await expect(transfer.getByLabel('공유 링크')).toHaveValue(/#config=/)
      })
    })
  }
})
