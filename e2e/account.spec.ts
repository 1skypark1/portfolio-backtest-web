// The account tabs (docs/CONTRACT.md §8.12, M6 S11) against a fake gateway that answers with the synthetic examples of
// crates/pbl-gateway/api/examples. No real gateway, broker, key or ledger is involved. The passkey flows run on
// Chromium's virtual authenticator (CDP WebAuthn); WebKit is not covered, so the phone check stays with the owner.

import type { Page, Route } from '@playwright/test'
import { addVirtualAuthenticator, callsTo, freshGateway, openGateway, useGateway, type FakeGateway, withSell, withWeights } from './fixtures/account/gateway'
import { PUSH_KEY, stubPush } from './fixtures/account/push'
import { setHalted } from './fixtures/account/halted'
import { cancelBeforeStatusError } from './fixtures/account/cancel'
import { held } from './fixtures/account/held'
import { examples } from './fixtures/account/examples.mjs'
import { comeBack, drawLate, expect, test, goTab } from './fixtures'
import { overflowOffenders } from './overflow'
import { overlapOffenders } from './overlap'

// The example plan's cutoff is 05:50 on 4 January 2000 in Korea: the specs that place a plan by hand stand before it.
const BEFORE_CUTOFF = new Date('2000-01-03T16:00:00.000Z')

const ZERO_PLAN_ID = '00000000000000000000000000'

async function start(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await openGateway(page, gw, hash || '#/lab')
  // The lab mounts only once its tab is opened, so an address of another tab is ready when its own screen is.
  await page.waitForSelector('[data-testid="account"], [data-testid="display"]', { timeout: 20_000, state: 'attached' })
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

test.describe('without a session', () => {
  test('the lab opens with no login and asks the gateway for nothing', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/api/')) asked.push(r.url())
    })
    const gw = freshGateway()
    gw.session = false
    await start(page, gw)
    await expect(page.getByTestId('display')).toBeVisible()
    await expect(page.getByTestId('tab-lab')).toHaveAttribute('aria-current', 'page')
    expect(asked).toEqual([])
    expect(gw.calls).toEqual([])
  })

  test('the three account tabs show the login screen and no account data', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    await start(page, gw)
    for (const id of ['home', 'rebalance', 'log'] as const) {
      await goTab(page, id)
      await expect(page.getByTestId('login')).toBeVisible()
      await expect(page.getByTestId('login-button')).toBeVisible()
      await expect(page.getByTestId('home')).toHaveCount(0)
      await expect(page.getByTestId('rebalance')).toHaveCount(0)
      await expect(page.getByTestId('log')).toHaveCount(0)
      await expect(page.locator('body')).not.toContainText('$100.00')
    }
    // The lab is still there, still without a login.
    await page.getByTestId('tab-lab').click()
    await expect(page.getByTestId('display')).toBeVisible()
  })

  test('a gateway that cannot be reached is not a login screen', async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/status', { status: 502 })
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    await expect(page.getByTestId('login')).toHaveCount(0)
    gw.force.delete('GET /api/v1/status')
    await page.getByTestId('retry').click()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('a server that answers every path with the app page is read as unreachable', async ({ page }) => {
    await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>app</title>' }))
    await page.goto('/')
    await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
    await goTab(page, 'home')
    await expect(page.getByTestId('gateway-error')).toBeVisible()
  })

  test('the owner enrolls with a code from the Mac, then logs in, with a passkey', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    await addVirtualAuthenticator(page)
    await start(page, gw)
    await goTab(page, 'home')

    // Login is refused while no passkey is registered.
    await page.getByTestId('login-button').click()
    await expect(page.getByTestId('login-error')).toContainText('등록된 패스키')

    // A wrong code says so and registers nothing.
    await page.getByTestId('enroll-code').fill('WRONG')
    await page.getByTestId('enroll-button').click()
    await expect(page.getByTestId('login-error')).toContainText('코드')
    expect(gw.credentialIds).toEqual([])
    // no fingerprint unless this device's own registration went through (SEC2)
    await expect(page.getByTestId('enroll-fingerprint')).toHaveCount(0)

    await page.getByTestId('enroll-code').fill(' a1b2c3d4 ')
    await page.getByTestId('enroll-button').click()
    await expect(page.getByTestId('enroll-done')).toBeVisible()
    expect(gw.credentialIds).toHaveLength(1)
    // SEC2: the phone shows the fingerprint the Mac shows (SHA-256 of the credential id, first 8 bytes) and says to approve there
    await expect(page.getByTestId('enroll-done')).toContainText('Mac에서 승인하세요')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(gw.credentialIds[0])))
    const hex = Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')
    await expect(page.getByTestId('enroll-fingerprint')).toHaveText(hex.match(/.{4}/g)!.join('-'))
    const verify = callsTo(gw, 'POST', '/api/v1/enroll/verify').at(-1)!
    expect((verify.body as { code: string }).code).toBe('a1b2c3d4')
    expect(verify.headers['x-pbl-request']).toBe('1')

    await page.getByTestId('login-button').click()
    await expect(page.getByTestId('home')).toBeVisible()
    const login = callsTo(gw, 'POST', '/api/v1/auth/verify').at(-1)!
    expect(login.headers['x-pbl-request']).toBe('1')
    expect(login.body).not.toHaveProperty('purpose')
  })

  test('says to wait when the gateway limits logins', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    gw.force.set('POST /api/v1/auth/options', { status: 429, body: { error: 'RATE_LIMITED' } })
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('login-button').click()
    await expect(page.getByTestId('login-error')).toContainText('잠시')
  })
})

test.describe('home', () => {
  test('shows the balance, each weight against its band, the curve and the state', async ({ page }) => {
    const gw = freshGateway()
    gw.plan = clone(examples.plansNone)
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('home-total')).toContainText('$100.00')
    await expect(page.getByTestId('home-total')).toContainText('₩1,000.00')
    await expect(page.getByTestId('home-cash')).toContainText('$10.00')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'idle')
    await expect(page.getByTestId('home-status')).toContainText('할 일 없음')
    const row = page.getByTestId('position-row')
    await expect(row).toHaveCount(1)
    await expect(row).toHaveAttribute('data-band', 'inside')
    await expect(row).toContainText('AAA')
    await expect(row).toContainText('10.00%')
    await expect(row).toContainText('5.00%')
    await expect(row).toContainText('15.00%')
    await expect(row).toContainText('범위 안')
    await expect(page.getByTestId('curve')).toBeVisible()
    await expect(page.getByTestId('home-ledger')).toContainText('정상')
    // A target change is waiting: its contents and its time come from GET /api/v1/target.
    const pending = page.getByTestId('target-pending')
    await expect(pending).toBeVisible()
    await expect(pending).toContainText('2000-01-06 23:30')
    await expect(pending).toContainText('AAA')
    await expect(pending).toContainText('50.00%')
    await expect(pending).toContainText('BBB')
  })

  test('says what a band breach and a holding outside the target are, in words', async ({ page }) => {
    const gw = freshGateway()
    gw.plan = clone(examples.plansNone)
    const base = gw.account.positions[0]
    gw.account.positions = [
      { ...base, symbol: 'AAA', band: 'above', weightPct: 20 },
      { ...base, symbol: 'BBB', band: 'below', weightPct: 2 },
      { ...base, symbol: 'CCC', band: 'untracked', targetPct: 0, lowerPct: 0, upperPct: 0, weightPct: 0 },
    ]
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('position-row').nth(0)).toContainText('위로 이탈')
    await expect(page.getByTestId('position-row').nth(1)).toContainText('아래로 이탈')
    await expect(page.getByTestId('position-row').nth(2)).toContainText('목표 밖')
  })

  for (const width of [768, 1280]) {
    test(`speaks of a range only where the rule has one, and no word lies on another at ${width} (#207)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 2400 })
      const gw = withWeights('written')
      await start(page, gw)
      await goTab(page, 'home')
      const rows = page.getByTestId('position-row')
      await expect(rows).toHaveCount(3)
      await expect(page.getByRole('heading', { name: '비중과 목표' })).toBeVisible()
      await expect(rows.first()).toContainText('현재 49.90% · 목표 50.00%')
      await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'idle')
      await expect(page.getByTestId('home')).not.toContainText(/범위|비중과 밴드/)
      expect(await overlapOffenders(page, '.acct-position, .acct-state')).toEqual([])
      withWeights('flat', gw)
      await page.reload()
      await expect(rows.first()).toContainText('아래로 이탈')
      await expect(rows.first()).toContainText('범위 폭 0')
      await expect(page.getByTestId('home-status')).toContainText('2종목이 허용 범위 밖입니다.')
      expect(await overlapOffenders(page, '.acct-position, .acct-state')).toEqual([])
    })
  }

  test('names an unfunded plan as short of dollars', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'short')
    await expect(page.getByTestId('home-status')).toContainText('달러 부족')
  })

  test('does not say there is nothing to do when the plan could not be read', async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/plans/current', { status: 502 })
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'unknown')
    await expect(page.getByTestId('home-status')).not.toContainText('할 일 없음')
    await expect(page.getByTestId('gateway-error')).toBeVisible()
  })

  test('marks a funded open plan as ready', async ({ page }) => {
    const gw = freshGateway()
    gw.plan.plan.funded = true
    gw.plan.plan.dollars.shortUsd = '0.00'
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'plan')
    await expect(page.getByTestId('home-status')).toContainText('계획 있음')
  })

  test('a halt shows the code, the old values as last read, and no way to resume from the phone', async ({ page }) => {
    const gw = freshGateway()
    setHalted(gw, { haltCodes: ['OWNER_HALT', 'UNKNOWN_ORDER'], haltedBy: 'owner-mac' })
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'halted')
    await expect(page.getByTestId('home-status')).toContainText('정지')
    await expect(page.getByTestId('halted-note')).toContainText('Mac')
    // The codes are said in words; a code without words of its own would stand as it is.
    await expect(page.getByTestId('halted-note')).toContainText('폰이나 Mac에서 정지함')
    await expect(page.getByTestId('halted-note')).toContainText('구별할 수 없는 주문')
    await expect(page.getByTestId('halted-note')).not.toContainText('OWNER_HALT')
    await expect(page.getByTestId('home-total')).toContainText('마지막으로 읽은 값')
    await expect(page.getByTestId('halt-button')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /재개/ })).toHaveCount(0)
  })

  test('says when the numbers are old', async ({ page }) => {
    const gw = freshGateway()
    gw.account.stale = true
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home-total')).toContainText('마지막으로 읽은 값')
  })

  for (const width of [768, 1280]) {
    test(`says in the state line that the data is old, and no word lies on another at ${width} (#240)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const gw = freshGateway()
      gw.plan = clone(examples.plansNone)
      gw.account.stale = true
      await start(page, gw)
      await goTab(page, 'home')
      const line = page.getByTestId('home-status')
      await expect(line).toHaveAttribute('data-state', 'stale')
      await expect(line).toContainText('데이터가 오래됨')
      await expect(line).toContainText('Mac의 인터넷 연결을 확인하세요')
      expect(await overlapOffenders(page, '.acct-state')).toEqual([])
      expect(await overflowOffenders(page)).toEqual([])
    })
  }

  test('the halt button asks twice, then sends the marked request and shows the halt', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('halt-button').click()
    expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(0)
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('home-status')).toHaveAttribute('data-state', 'halted')
    const sent = callsTo(gw, 'POST', '/api/v1/halt')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.headers['x-pbl-request']).toBe('1')
    await expect(page.getByTestId('halt-button')).toHaveCount(0)
  })

  test('the pending target change can be cancelled from the phone', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('target-cancel').click()
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('target-pending')).toHaveCount(0)
    expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')[0]!.headers['x-pbl-request']).toBe('1')
  })

  for (const [name, next, says, focus] of [
    ['another change', { targetHashPrefix: 'feedfeed', assets: [{ symbol: 'NEW', weightBp: 10000 }] }, '대기 중인 변경이 바뀌었습니다', 'target-cancel'],
    ['the same change proposed again', { effectiveAt: '2000-01-07T14:30:00.000Z' }, '대기 중인 변경이 바뀌었습니다', 'target-cancel'],
    ['no change any more', null, '대기 중인 변경이 더 이상 없습니다', 'target-open'],
  ] as const) {
    test(`confirming a cancel when ${name} is waiting cancels nothing and shows that (#168)`, async ({ page }) => {
      const gw = freshGateway()
      const shown = gw.target.pending
      await start(page, gw)
      await goTab(page, 'home')
      await page.getByTestId('target-cancel').click()
      await expect(page.getByTestId('target-cancel-confirm')).toBeVisible()
      const waiting = next && { ...shown, ...next }
      gw.target = { ...gw.target, pending: waiting }
      gw.status = { ...gw.status, targetPending: waiting && { effectiveAt: waiting.effectiveAt } }
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('action-error')).toContainText(says)
      const sent = callsTo(gw, 'DELETE', '/api/v1/target/pending')
      expect(sent.map((c) => c.query)).toEqual([`?${new URLSearchParams({ targetHashPrefix: shown.targetHashPrefix, effectiveAt: shown.effectiveAt })}`])
      expect(gw.target.pending).toEqual(waiting)
      await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
      await expect(page.getByTestId('target-pending')).toHaveCount(waiting ? 1 : 0)
      if (waiting?.targetHashPrefix === 'feedfeed') await expect(page.getByTestId('target-pending')).toContainText('NEW')
      await expect(page.getByTestId(focus)).toBeFocused()
    })
  }

  for (const [name, answer, says] of [
    ['is refused as malformed', (route: Route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_pending"}' }), 'invalid_pending'],
    ['loses its connection', (route: Route) => route.abort('internetdisconnected'), 'Mac에 연결하지 못했습니다'],
  ] as const) {
    test(`a cancel that ${name} says so and can be sent again (#168)`, async ({ page }) => {
      const gw = freshGateway()
      await start(page, gw)
      await goTab(page, 'home')
      const refuse = (route: Route) => (route.request().method() === 'DELETE' ? answer(route) : route.fallback())
      await page.route('**/api/v1/target/pending?*', refuse)
      await page.getByTestId('target-cancel').click()
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('action-error')).toContainText(says)
      await expect(page.getByTestId('target-pending')).toBeVisible()
      expect(gw.target.pending).not.toBeNull()
      // The question stays, so the same cancel can be sent again.
      await page.unroute('**/api/v1/target/pending?*', refuse)
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      await expect(page.getByTestId('action-error')).toHaveCount(0)
    })
  }

  // The server has nothing waiting and the status that would say so cannot be read: the target, read after it, says it.
  test('a cancel with nothing waiting, then a status that cannot be read, takes the card away (#189)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('target-cancel').click()
    gw.target = { ...gw.target, pending: null }
    gw.status = { ...gw.status, targetPending: null }
    gw.force.set('GET /api/v1/status', { status: 500 })
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('action-error')).toContainText('대기 중인 변경이 더 이상 없습니다')
    await expect(page.getByTestId('status-unread')).toContainText('상태를 다시 읽지 못했습니다')
    await expect(page.getByTestId('target-pending')).toHaveCount(0)
  })

  test('a waiting change is called the last read one only while nothing read later says what waits (#189)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('target-pending')).toBeVisible()
    gw.force.set('GET /api/v1/status', { status: 500 })
    gw.force.set('GET /api/v1/target', { status: 500 })
    await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByTestId('status-unread')).toBeVisible()
    await expect(page.getByTestId('target-pending')).toContainText('마지막으로 읽은 값입니다')
    await expect(page.getByTestId('target-cancel')).toHaveCount(0)
  })

  /** Holds the reads of the target until `answer` is called: the gateway has not answered yet. */
  async function holdTarget(page: Page): Promise<() => void> {
    let answer = (): void => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route(
      (url) => url.pathname === '/api/v1/target',
      async (route) => {
        await held
        await route.fallback()
      },
    )
    return answer
  }

  test('a failed status read leaves the old card marked while the target is still being read again (#189)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('target-cancel').click()
    gw.target = { ...gw.target, pending: null }
    gw.status = { ...gw.status, targetPending: null }
    gw.force.set('GET /api/v1/status', { status: 500 })
    const answer = await holdTarget(page)
    await page.getByTestId('target-cancel-confirm').click()
    await expect(page.getByTestId('action-error')).toContainText('대기 중인 변경이 더 이상 없습니다')
    await expect(page.getByTestId('status-unread')).toBeVisible()
    await expect(page.getByTestId('target-pending')).toContainText('마지막으로 읽은 값입니다')
    answer()
    await expect(page.getByTestId('target-pending')).toHaveCount(0)
  })

  test('on the return to the app too, a target still being read again is the last read one once the status fails (#189)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('target-pending')).toBeVisible()
    await expect(page.getByTestId('target-pending')).not.toContainText('마지막으로 읽은 값')
    gw.force.set('GET /api/v1/status', { status: 500 })
    const answer = await holdTarget(page)
    await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByTestId('status-unread')).toBeVisible()
    await expect(page.getByTestId('target-pending')).toContainText('마지막으로 읽은 값입니다')
    // The target, asked for after the status read that failed, says what waits now.
    answer()
    await expect(page.getByTestId('target-pending')).not.toContainText('마지막으로 읽은 값')
  })

  test('a refused cancel keeps its notice when the status cannot be read after it (#168)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('target-cancel').click()
    gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed', assets: [{ symbol: 'NEW', weightBp: 10000 }] } }
    gw.force.set('GET /api/v1/status', { status: 500 })
    const failed = page.waitForResponse((r) => r.url().endsWith('/api/v1/status') && r.status() === 500)
    await page.getByTestId('target-cancel-confirm').click()
    await failed
    await expect(page.getByTestId('target-pending')).toContainText('NEW')
    // The new change was read after the failed status: it is not called the last read one.
    await expect(page.getByTestId('target-pending')).not.toContainText('마지막으로 읽은 값')
    await expect(page.getByTestId('action-error')).toContainText('대기 중인 변경이 바뀌었습니다')
    await expect(page.getByTestId('target-cancel')).toBeFocused()
  })

  for (const width of [768, 1280]) {
    test(`a taken cancel whose status cannot be read keeps the home and says that it was taken, at ${width} (#233)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const gw = freshGateway()
      await start(page, gw)
      await goTab(page, 'home')
      await cancelBeforeStatusError(page, gw)
      await expect(page.getByTestId('cancel-accepted')).toContainText('목표 변경 취소 요청은 받아들여졌습니다')
      await expect(page.getByTestId('home')).toBeVisible()
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      await expect(page.getByTestId('target-open')).toBeFocused()
      // Read again, the status takes the line away.
      gw.force.clear()
      await page.getByTestId('status-retry').click()
      await expect(page.getByTestId('cancel-accepted')).toHaveCount(0)
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
    })
  }

  /** The cancel is asked for and sent, and has no answer. */
  async function sendHeldCancel(page: Page) {
    const cancels = await held(page, '**/api/v1/target/pending?*', 'DELETE')
    await page.getByTestId('target-cancel').click()
    await page.getByTestId('target-cancel-confirm').click()
    await expect.poll(cancels.count).toBe(1)
    return cancels
  }

  test('a target asked for before the cancel and answered after it does not bring the change back (#233)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    // The change is read, so what is held is a later read.
    await expect(page.getByTestId('target-cancel')).toBeVisible()
    const before = JSON.stringify(gw.target)
    const targets = await held(page, '**/api/v1/target')
    await cancelBeforeStatusError(page, gw)
    await expect(page.getByTestId('cancel-accepted')).toBeVisible()
    await expect.poll(targets.count).toBeGreaterThan(0)
    await targets.answer(targets.count() - 1, before)
    await page.waitForTimeout(300)
    await expect(page.getByTestId('target-pending')).toHaveCount(0)
  })

  test('a slow cancel can be sent again, and what the first says late is nothing (#233)', async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    const cancels = await sendHeldCancel(page)
    const confirm = page.getByTestId('target-cancel-confirm')
    await expect(confirm).toHaveAttribute('aria-disabled', 'true')
    await page.clock.fastForward(8_000)
    await expect(page.getByTestId('ask-slow')).toContainText('변경 취소 요청에 아직 답이 없습니다')
    await expect(page.getByTestId('target-keep')).toHaveAttribute('aria-disabled', 'true')
    await expect(confirm).toHaveAttribute('aria-disabled', 'false')
    await expect(confirm).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(cancels.count).toBe(2)
    await expect(page.getByTestId('ask-slow')).toHaveCount(0)
    await page.clock.fastForward(8_000)
    await expect(page.getByTestId('ask-slow')).toHaveCount(1)
    await cancels.take(1)
    await expect(page.getByTestId('target-pending')).toHaveCount(0)
    await expect(page.getByTestId('ask-slow')).toHaveCount(0)
    await expect(page.getByTestId('target-open')).toBeFocused()
    await cancels.fail(0)
    await page.waitForTimeout(300)
    await expect(page.getByTestId('action-error')).toHaveCount(0)
    await expect(page.getByTestId('said-cancel')).toHaveCount(0)
  })

  test('a slow cancel of a change that was replaced does not hold the question about the new one (#233)', async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    const cancels = await sendHeldCancel(page)
    await page.clock.fastForward(8_000)
    await expect(page.getByTestId('ask-slow')).toBeVisible()
    gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed', assets: [{ symbol: 'NEW', weightBp: 10000 }] } }
    await comeBack(page)
    await expect(page.getByTestId('target-pending')).toContainText('NEW')
    await page.getByTestId('target-cancel').click()
    await expect(page.getByTestId('target-cancel-confirm')).toBeVisible()
    await page.getByTestId('target-keep').click()
    await expect(page.getByTestId('target-cancel')).toBeFocused()
    expect(cancels.count()).toBe(1)
  })

  test('a change that another replaced is said once the newer request is slow too (#234)', async ({ page }) => {
    await page.clock.install()
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    const cancels = await sendHeldCancel(page)
    await page.clock.fastForward(8_000)
    await page.getByTestId('target-cancel-confirm').click()
    await expect.poll(cancels.count).toBe(2)
    gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed', assets: [{ symbol: 'NEW', weightBp: 10000 }] } }
    await cancels.take(0)
    await expect(page.getByTestId('target-pending')).toContainText('NEW')
    await page.clock.fastForward(8_000)
    await expect(page.getByTestId('action-error')).toContainText('대기 중인 변경이 바뀌었습니다')
    await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
  })

  for (const tab of ['market', 'log'] as const) {
    test(`a cancel answered after the home was left for the ${tab} is said there once (#233)`, async ({ page }) => {
      const gw = freshGateway()
      await start(page, gw)
      await goTab(page, 'home')
      const cancels = await sendHeldCancel(page)
      await goTab(page, tab)
      // The log reads the status again; that it cannot be read does not say the cancel a second time.
      if (tab === 'log') {
        await expect(page.getByTestId('log')).toBeVisible()
        gw.force.set('GET /api/v1/status', { status: 500 })
      }
      await cancels.take(0)
      const said = page.getByTestId('said-cancel')
      await expect(said).toContainText('목표 변경을 취소했습니다')
      if (tab === 'log') await expect(page.getByTestId('status-unread')).toBeVisible()
      await expect(page.getByTestId('cancel-accepted')).toHaveCount(0)
      gw.force.clear()
      await goTab(page, 'home')
      await expect(page.getByTestId('home')).toBeVisible()
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      await expect(said).toHaveCount(1)
      await said.getByRole('button', { name: '확인' }).click()
      await expect(said).toHaveCount(0)
    })
  }

  test('a cancel refused for want of a session says so on the login screen (#233)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    const cancels = await sendHeldCancel(page)
    gw.session = false
    await cancels.refuse(0)
    await expect(page.getByTestId('login')).toBeVisible()
    await expect(page.getByTestId('said-cancel')).toContainText('목표 변경을 취소하지 못했습니다')
  })

  for (const refused of [true, false]) {
    test(`the focus comes back after a ${refused ? 'refused' : 'taken'} cancel drawn later than the next frame (#201)`, async ({ page }) => {
      await drawLate(page)
      const gw = freshGateway()
      await start(page, gw)
      await goTab(page, 'home')
      // The answer comes once every message sent before it is through, so that none of them draws it early.
      await page.route('**/api/v1/target/pending?*', async (route) => {
        await new Promise((done) => setTimeout(done, 400))
        await route.fallback()
      })
      await page.getByTestId('target-cancel').click()
      if (refused) gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed' } }
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
      await expect(page.getByTestId(refused ? 'target-cancel' : 'target-open')).toBeFocused()
    })
  }

  test('presses while a cancel waits, and Enter after its refusal, send nothing more (#201)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    let answer = () => {}
    let sent = 0
    await page.route('**/api/v1/target/pending?*', async (route) => {
      sent += 1
      await new Promise<void>((done) => (answer = done))
      await route.fallback()
    })
    await page.getByTestId('target-cancel').click()
    const confirm = page.getByTestId('target-cancel-confirm')
    await confirm.focus()
    gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed' } }
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter')
    await expect.poll(() => sent).toBe(1)
    await expect(confirm).toHaveAttribute('aria-disabled', 'true')
    await expect(confirm).toHaveCSS('opacity', '0.45')
    await expect(confirm).toBeFocused()
    await page.keyboard.press('Enter')
    // What is sent cannot be kept back: 그대로 두기 does not close the question meanwhile.
    await expect(page.getByTestId('target-keep')).toHaveAttribute('aria-disabled', 'true')
    await page.getByTestId('target-keep').click({ force: true })
    await expect(confirm).toBeVisible()
    answer()
    await expect(page.getByTestId('target-cancel')).toBeFocused()
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    expect(sent).toBe(1)
    expect(gw.target.pending).not.toBeNull()
  })

  for (const width of [820, 1280]) {
    test(`a second press where 변경 취소 was does not confirm the cancel, at ${width}`, async ({ page }) => {
      const gw = freshGateway()
      await page.setViewportSize({ width, height: 900 })
      await start(page, gw)
      await goTab(page, 'home')
      const ask = page.getByTestId('target-cancel')
      await ask.scrollIntoViewIfNeeded()
      const box = (await ask.boundingBox())!
      await ask.click()
      // The safe answer takes the whole place of what was pressed, and the focus with it: the screen does not move.
      const keep = page.getByTestId('target-keep')
      await expect(keep).toBeFocused()
      expect(await keep.boundingBox()).toEqual(box)
      const confirm = (await page.getByTestId('target-cancel-confirm').boundingBox())!
      expect(confirm.y).toBeGreaterThanOrEqual(box.y + box.height)
      await keep.click()
      await expect(ask).toBeFocused()
      expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(0)
    })
  }

  test('a cancel being confirmed closes and says so when a reread shows another change (#168)', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('target-cancel').click()
    gw.target = { ...gw.target, pending: { ...gw.target.pending, targetHashPrefix: 'feedfeed' } }
    gw.status = { ...gw.status, ledger: { ...gw.status.ledger, headSeq: gw.status.ledger.headSeq + 1 } }
    // Halting reads the status again, and with it the target.
    await page.getByTestId('halt-button').click()
    await page.getByTestId('halt-confirm').click()
    await expect(page.getByTestId('action-error')).toContainText('대기 중인 변경이 바뀌었습니다')
    await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
    expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(0)
  })

  test('logging out ends the session and brings the login screen back', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('logout').click()
    await expect(page.getByTestId('login')).toBeVisible()
    expect(callsTo(gw, 'POST', '/api/v1/auth/logout')[0]!.headers['x-pbl-request']).toBe('1')
  })

  async function signedIn(page: Page, gw: FakeGateway): Promise<void> {
    gw.session = false
    await addVirtualAuthenticator(page)
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('enroll-code').fill('a1b2c3d4')
    await page.getByTestId('enroll-button').click()
    await page.getByTestId('login-button').click()
    await expect(page.getByTestId('home')).toBeVisible()
  }

  test('the target window opens on the target in force, with its limits and rule, and sends the change after a fresh signature', async ({ page }) => {
    const gw = freshGateway()
    await signedIn(page, gw)
    await page.getByTestId('target-open').click()
    const dialog = page.getByTestId('target-dialog')
    await expect(dialog).toBeVisible()
    // Weights, limits and rule come from GET /api/v1/target (AAA 60 [50-70], BBB 40, band 5 full).
    await expect(dialog.getByTestId('target-symbol')).toHaveCount(2)
    await expect(dialog.getByTestId('target-symbol').nth(0)).toHaveValue('AAA')
    await expect(dialog.getByTestId('target-weight').nth(0)).toHaveValue('60')
    await expect(dialog.getByTestId('target-weight').nth(1)).toHaveValue('40')
    await dialog.locator('summary').first().click()
    await expect(dialog.getByTestId('target-lower').nth(0)).toHaveValue('50')
    await expect(dialog.getByTestId('target-upper').nth(0)).toHaveValue('70')
    await expect(dialog.getByTestId('target-rule')).toHaveValue('band')
    await expect(dialog.getByTestId('target-band')).toHaveValue('5')
    await expect(dialog.getByTestId('target-sum')).toContainText('100.00%')
    // The rule is known, so no confirmation box and no "unknown rule" warning; the reserved cooldown has no input.
    await expect(dialog.getByTestId('target-ack')).toHaveCount(0)
    await expect(dialog.getByTestId('target-warning')).toHaveCount(0)
    await expect(dialog.getByTestId('target-cooldown')).toHaveCount(0)
    await expect(dialog.getByTestId('target-submit')).toBeEnabled()

    await dialog.getByTestId('target-weight').nth(0).fill('50')
    await dialog.getByTestId('target-weight').nth(1).fill('50')
    await dialog.getByTestId('target-submit').click()
    await expect(dialog.getByTestId('target-done')).toContainText('2000')

    // The order of the three calls is the point: a signature for this purpose, then the change.
    const order = gw.calls.map((c) => `${c.method} ${c.path}`).filter((c) => /^POST .*(auth\/(options|verify)|\/target)$/.test(c))
    expect(order.slice(-3)).toEqual(['POST /api/v1/auth/options', 'POST /api/v1/auth/verify', 'POST /api/v1/target'])
    expect((callsTo(gw, 'POST', '/api/v1/auth/verify').at(-1)!.body as { purpose: string }).purpose).toBe('target')
    const posted = callsTo(gw, 'POST', '/api/v1/target')[0]!
    expect(posted.body).toEqual({
      assets: [
        { symbol: 'AAA', weightBp: 5000, lowerBp: 5000, upperBp: 7000 },
        { symbol: 'BBB', weightBp: 5000 },
      ],
      rule: { kind: 'band', bandBp: 500, policy: 'full' },
      cooldownHours: 72,
    })
    expect(posted.headers['x-pbl-request']).toBe('1')
  })

  test('sends the cooldownHours of the target in force unchanged, whatever it is', async ({ page }) => {
    const gw = freshGateway()
    gw.target.current.cooldownHours = 96
    await signedIn(page, gw)
    await page.getByTestId('target-open').click()
    await page.getByTestId('target-weight').nth(0).fill('50')
    await page.getByTestId('target-weight').nth(1).fill('50')
    await page.getByTestId('target-submit').click()
    await expect(page.getByTestId('target-done')).toBeVisible()
    expect((callsTo(gw, 'POST', '/api/v1/target')[0]!.body as { cooldownHours: number }).cooldownHours).toBe(96)
  })

  test('the window reads the target again each time it opens, so a screen left open never fills it from an old one', async ({ page }) => {
    const gw = freshGateway()
    await signedIn(page, gw)
    // The target changed after this screen read it (the waiting change took effect: AAA 70, BBB 30, no limits).
    gw.target = {
      current: { ...gw.target.pending, effectiveAt: '2000-01-06T14:30:00.000Z', assets: [{ symbol: 'AAA', weightBp: 7000 }, { symbol: 'BBB', weightBp: 3000 }], rule: { kind: 'calendar', period: 'monthly' } },
      pending: null,
    }
    const before = callsTo(gw, 'GET', '/api/v1/target').length
    await page.getByTestId('target-open').click()
    await expect(page.getByTestId('target-weight').nth(0)).toHaveValue('70')
    await expect(page.getByTestId('target-weight').nth(1)).toHaveValue('30')
    await expect(page.getByTestId('target-rule')).toHaveValue('calendar')
    await expect(page.getByTestId('target-replaces')).toHaveCount(0)
    expect(callsTo(gw, 'GET', '/api/v1/target').length).toBeGreaterThan(before)
  })

  test('when the target cannot be read the window says so, sends nothing, and fills in on retry', async ({ page }) => {
    const gw = freshGateway()
    await signedIn(page, gw)
    gw.force.set('GET /api/v1/target', { status: 404, body: { error: 'not_found' } })
    await page.getByTestId('target-open').click()
    const dialog = page.getByTestId('target-dialog')
    await expect(dialog.getByTestId('gateway-error')).toBeVisible()
    await expect(dialog.getByTestId('target-submit')).toBeDisabled()
    await expect(dialog.getByTestId('target-add')).toBeDisabled()
    gw.force.delete('GET /api/v1/target')
    await dialog.getByTestId('retry').click()
    await expect(dialog.getByTestId('target-weight').nth(0)).toHaveValue('60')
    await expect(dialog.getByTestId('target-submit')).toBeEnabled()
  })

  test('a failed read of the target is reported on the home screen too', async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/target', { status: 502 })
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('gateway-error')).toBeVisible()
  })

  test('with a change already waiting, the window says a new proposal replaces it', async ({ page }) => {
    const gw = freshGateway()
    await signedIn(page, gw)
    await page.getByTestId('target-open').click()
    await expect(page.getByTestId('target-replaces')).toContainText('대체')
  })

  test('for the first target there is no rule to start from: none is chosen for the owner and a confirmation is needed', async ({ page }) => {
    const gw = freshGateway()
    gw.target = { current: null, pending: null }
    gw.status = { ...gw.status, targetPending: null }
    await signedIn(page, gw)
    await page.getByTestId('target-open').click()
    const dialog = page.getByTestId('target-dialog')
    await expect(dialog.getByTestId('target-symbol')).toHaveCount(0)
    await dialog.getByTestId('target-add').click()
    await dialog.getByTestId('target-symbol').fill('AAA')
    await dialog.getByTestId('target-weight').fill('100')
    await expect(dialog.getByTestId('target-rule')).toHaveValue('')
    await expect(dialog.getByTestId('target-submit')).toBeDisabled()
    await expect(dialog.getByTestId('target-problems')).toContainText('규칙')
    await dialog.getByTestId('target-rule').selectOption('none')
    await expect(dialog.getByTestId('target-submit')).toBeDisabled()
    await dialog.getByTestId('target-ack').check()
    await expect(dialog.getByTestId('target-submit')).toBeEnabled()
    // The confirmation was for these values: changing one takes it back.
    await dialog.getByTestId('target-weight').fill('100.00')
    await expect(dialog.getByTestId('target-ack')).not.toBeChecked()
    await expect(dialog.getByTestId('target-submit')).toBeDisabled()
    await dialog.getByTestId('target-ack').check()
    await dialog.getByTestId('target-submit').click()
    await expect(dialog.getByTestId('target-done')).toBeVisible()
    expect(callsTo(gw, 'POST', '/api/v1/target')[0]!.body).toEqual({ assets: [{ symbol: 'AAA', weightBp: 10000 }], rule: { kind: 'none' }, cooldownHours: 72 })
  })

  test('says so when the target is the same as the current one', async ({ page }) => {
    const gw = freshGateway()
    await signedIn(page, gw)
    await page.getByTestId('target-open').click()
    gw.force.set('POST /api/v1/target', { status: 409, body: { error: 'target-unchanged' } })
    await page.getByTestId('target-submit').click()
    await expect(page.getByTestId('target-error')).toContainText('같습니다')
  })
})

test.describe('rebalance', () => {
  test.beforeEach(({ page }) => page.clock.setFixedTime(BEFORE_CUTOFF))

  test('an unfunded plan shows what is short and both ways out, and tells the owner to place it in the Toss app', async ({ page }) => {
    const gw = withSell()
    await start(page, gw)
    await goTab(page, 'rebalance')
    const plan = page.getByTestId('plan')
    await expect(plan).toBeVisible()
    await expect(plan).toHaveAttribute('data-funded', 'false')
    await expect(page.getByTestId('plan-state')).toContainText('검토 대기')
    await expect(page.getByTestId('plan-dollars')).toContainText('$5.00')
    await expect(page.getByTestId('plan-dollars')).toContainText('$10.00')
    await expect(page.getByTestId('plan-funding')).toContainText('달러 부족')
    await expect(page.getByTestId('plan-funding')).toContainText('환전')
    await expect(page.getByTestId('plan-funding')).toContainText('매도만')
    await expect(page.getByTestId('leg-row')).toHaveCount(2)
    const leg = page.getByTestId('leg-row').first()
    await expect(leg).toContainText('AAA')
    await expect(leg).toContainText('매수')
    await expect(leg).toContainText('1주')
    await expect(leg).toContainText('$10.00')
    await expect(leg).toHaveAttribute('data-match', 'none')
    await expect(page.getByTestId('manual-guide')).toContainText('토스 앱')
    // A buy that is not covered is not to be placed: the leg and the guide both say so.
    await expect(page.getByTestId('leg-unfunded')).toContainText('지금 내지 않음')
    await expect(page.getByTestId('manual-unfunded')).toContainText('아직 내지 않습니다')
    await expect(page.getByTestId('plan-after')).toContainText('AAA')
    // The note on the denominator opens from the "?" on the card (#42).
    await expect(page.getByTestId('plan-after')).not.toContainText('분모')
    await page.getByRole('button', { name: '변경 후 비중 설명' }).click()
    await expect(page.locator('.tip__pop')).toContainText('분모')
    await page.keyboard.press('Escape')
    // This build never places, approves or arms an order.
    await expect(page.getByRole('button', { name: /주문|승인|무장|실행|전송|매수하기|매도하기/ })).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(ZERO_PLAN_ID)
    expect(gw.calls.filter((c) => /challenge|approve|arm/.test(c.path))).toEqual([])
  })

  test('shows which legs are bound to an order placed by hand, and which differ', async ({ page }) => {
    const gw = freshGateway()
    const leg = gw.plan.plan.legs[0]
    gw.plan.plan.legs = [
      { ...leg, legNo: 1, symbol: 'AAA', match: 'matched' },
      { ...leg, legNo: 2, symbol: 'BBB', match: 'different' },
      { ...leg, legNo: 3, symbol: 'CCC', side: 'SELL', match: 'none' },
    ]
    await start(page, gw)
    await goTab(page, 'rebalance')
    const rows = page.getByTestId('leg-row')
    await expect(rows.nth(0)).toHaveAttribute('data-match', 'matched')
    await expect(rows.nth(0)).toContainText('묶임')
    await expect(rows.nth(1)).toContainText('수량이 다름')
    await expect(rows.nth(2)).toContainText('매도')
    await expect(rows.nth(2)).toContainText('아직')
  })

  test('a funded plan has no shortfall box and says it is ready to place by hand', async ({ page }) => {
    const gw = freshGateway()
    gw.plan.plan.funded = true
    gw.plan.plan.dollars = { haveUsd: '20.00', needUsd: '10.00', shortUsd: '0.00' }
    await start(page, gw)
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('plan')).toHaveAttribute('data-funded', 'true')
    await expect(page.getByTestId('plan-funding')).toHaveCount(0)
    await expect(page.getByTestId('leg-unfunded')).toHaveCount(0)
    await expect(page.getByTestId('manual-unfunded')).toHaveCount(0)
  })

  test('skipping asks twice and sends the marked request for that plan', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'rebalance')
    await page.getByTestId('skip-button').click()
    expect(callsTo(gw, 'POST', `/api/v1/plans/${ZERO_PLAN_ID}/skip`)).toHaveLength(0)
    await page.getByTestId('skip-confirm').click()
    const sent = callsTo(gw, 'POST', `/api/v1/plans/${ZERO_PLAN_ID}/skip`)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.headers['x-pbl-request']).toBe('1')
    // The screen reads the plan again afterwards.
    await expect.poll(() => callsTo(gw, 'GET', '/api/v1/plans/current').length).toBeGreaterThan(1)
  })

  test('a plan that is no longer open says so', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'rebalance')
    gw.force.set(`POST /api/v1/plans/${ZERO_PLAN_ID}/skip`, { status: 409, body: { error: 'plan-not-open' } })
    await page.getByTestId('skip-button').click()
    await page.getByTestId('skip-confirm').click()
    await expect(page.getByTestId('skip-error')).toContainText('열려 있지 않')
  })

  test('a skipped plan is shown as skipped, with no skip button', async ({ page }) => {
    const gw = freshGateway()
    gw.plan.plan.state = 'SKIPPED'
    await start(page, gw)
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('plan-state')).toContainText('건너뜀')
    await expect(page.getByTestId('skip-button')).toHaveCount(0)
  })

  test('during a halt the plan is for reference only', async ({ page }) => {
    const gw = freshGateway()
    setHalted(gw)
    await start(page, gw)
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('rebalance-halted')).toContainText('참고용')
    await expect(page.getByTestId('skip-button')).toHaveCount(0)
  })

  test('with no plan it says so, and the extra-funds calculator still works', async ({ page }) => {
    const gw = freshGateway()
    gw.plan = clone(examples.plansNone)
    await start(page, gw)
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('no-plan')).toBeVisible()
    const form = page.getByTestId('contribution-form')
    // How it works opens from the "?" beside the title (#42).
    await expect(form).not.toContainText('부족분')
    await form.getByRole('button', { name: '추가 자금 계산 설명' }).click()
    await expect(page.locator('.tip__pop')).toContainText('부족분')
    await page.keyboard.press('Escape')
    await page.getByTestId('contribution-usd').fill('abc')
    await expect(page.getByTestId('contribution-submit')).toBeDisabled()
    await page.getByTestId('contribution-usd').fill('10')
    await page.getByTestId('contribution-submit').click()
    const result = page.getByTestId('contribution-result')
    await expect(result).toContainText('AAA')
    await expect(result).toContainText('1주')
    await expect(result).toContainText('$10.00')
    await expect(result).toContainText('$0.00')
    expect(callsTo(gw, 'GET', '/api/v1/contribution')[0]!.query).toBe('?usd=10')
  })

  test('an amount that buys nothing says so', async ({ page }) => {
    const gw = freshGateway()
    gw.contribution = { ...gw.contribution, legs: [], leftUsd: '3.00' }
    await start(page, gw)
    await goTab(page, 'rebalance')
    await page.getByTestId('contribution-usd').fill('3')
    await page.getByTestId('contribution-submit').click()
    await expect(page.getByTestId('contribution-result')).toContainText('살 수 있는')
  })

  test('the plan can arrive while the amount is being typed', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    let release = (): void => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/v1/plans/current', async (route) => {
      await held
      await route.fallback()
    })
    await goTab(page, 'rebalance')
    const amount = page.getByTestId('contribution-usd')
    await amount.click()
    await page.keyboard.type('1')
    release()
    await expect(page.getByTestId('plan')).toBeVisible()
    // The same field, still focused: a rebuilt form would lose the caret, and the next key with it.
    await expect(amount).toBeFocused()
    await page.keyboard.type('0')
    await expect(amount).toHaveValue('10')
    await expect(page.getByTestId('contribution-submit')).toBeEnabled()
  })

  test('the amount and its result stay through a failed read, a retry and a skip', async ({ page }) => {
    const gw = freshGateway()
    gw.force.set('GET /api/v1/plans/current', { status: 500, body: { error: 'internal' } })
    await start(page, gw)
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('gateway-error')).toBeVisible()
    await page.getByTestId('contribution-usd').fill('10')
    await page.getByTestId('contribution-submit').click()
    const kept = async (): Promise<void> => {
      await expect(page.getByTestId('contribution-usd')).toHaveValue('10')
      await expect(page.getByTestId('contribution-result')).toBeVisible()
    }
    await kept()
    gw.force.delete('GET /api/v1/plans/current')
    await page.getByTestId('retry').click()
    await expect(page.getByTestId('plan')).toBeVisible()
    await kept()
    gw.plan = clone(examples.plansNone)
    await page.getByTestId('skip-button').click()
    await page.getByTestId('skip-confirm').click()
    await expect(page.getByTestId('no-plan')).toBeVisible()
    await kept()
  })
})

test.describe('log', () => {
  test('lists the ledger rows and the fills against the assumed slippage', async ({ page }) => {
    const gw = freshGateway()
    gw.fills = { count: 3, since: '2000-01-03', meanDiffPct: 0.12, assumedSlipPct: 1 }
    await start(page, gw)
    await goTab(page, 'log')
    await expect(page.getByTestId('log')).toBeVisible()
    await expect(page.getByTestId('fills-summary')).toContainText('3')
    await expect(page.getByTestId('fills-summary')).toContainText('+0.12%')
    await expect(page.getByTestId('fills-summary')).toContainText('1.00%')
    await expect(page.getByTestId('fills-summary')).not.toContainText('종가 대비')
    const row = page.getByTestId('log-row')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('점검')
    await expect(row).toContainText('장이 닫혀')
    await expect(row).toContainText('AAA')
    await expect(row).toContainText('$10.00')
    await expect(page.getByTestId('log-more')).toHaveCount(0)
  })

  test('fill rows say buy or sell and carry the summary\'s sign: the unfavourable side is positive', async ({ page }) => {
    const gw = freshGateway()
    const fill = (seq: number, side: string, diffPct: number) => ({ seq, at: '2000-01-03T14:35:00.000Z', kind: 'FILL_OBSERVED', code: 'OK', symbol: 'AAA', side, qty: 1, priceUsd: '10.01', diffPct })
    // A fill whose order is not known has no side: the sign is shown but not called favourable or not.
    const sideless = { ...fill(4, 'BUY', 0.5), side: undefined }
    gw.logPages = [{ items: [fill(3, 'SELL', 0.3), fill(2, 'BUY', -0.2), fill(1, 'BUY', 0), sideless], next: null }]
    gw.fills = { count: 3, since: '2000-01-03', meanDiffPct: 0.12, assumedSlipPct: 1 }
    await start(page, gw)
    await goTab(page, 'log')
    const rows = page.getByTestId('log-row')
    await expect(rows).toHaveCount(4)
    await expect(rows.nth(3)).toContainText('+0.50%')
    await expect(rows.nth(3)).not.toContainText('불리')
    await expect(rows.nth(0)).toContainText('매도')
    await expect(rows.nth(0)).toContainText('+0.30%')
    await expect(rows.nth(0)).toContainText('불리')
    await expect(rows.nth(0).locator('.tone-up')).not.toHaveCount(0)
    await expect(rows.nth(1)).toContainText('매수')
    await expect(rows.nth(1)).toContainText('−0.20%')
    await expect(rows.nth(1)).toContainText('유리')
    await expect(rows.nth(1).locator('.tone-down')).not.toHaveCount(0)
    await expect(rows.nth(2)).toContainText('0.00%')
    await expect(rows.nth(2)).not.toContainText('불리')
    await expect(rows.nth(2)).not.toContainText('유리')
    // The row and the summary above it use one sign.
    await expect(page.getByTestId('fills-summary')).toContainText('+0.12%')
    // What the sign means opens from the "?" on the card (#42).
    await expect(page.getByTestId('fills-summary')).not.toContainText('불리')
    await page.getByRole('button', { name: '체결과 시뮬레이션 가정 설명' }).click()
    await expect(page.locator('.tip__pop')).toContainText('양수는 불리한 쪽입니다')
    await page.keyboard.press('Escape')
  })

  test('shows the difference against the close with the same sign, and "종가 전" while there is none', async ({ page }) => {
    const gw = freshGateway()
    const fill = (seq: number, extra: Record<string, unknown>) => ({ seq, at: '2000-01-03T14:35:00.000Z', kind: 'FILL_OBSERVED', code: 'OK', symbol: 'AAA', side: 'BUY', qty: 1, priceUsd: '10.01', diffPct: 0.1, ...extra })
    const manual = { ...fill(4, { closeDiffPct: -0.98 }), diffPct: undefined }
    const check = { seq: 5, at: '2000-01-03T14:35:00.000Z', kind: 'CHECK', code: 'MARKET_CLOSED', symbol: 'AAA', qty: 1, priceUsd: '10.00', diffPct: 0.1 }
    gw.logPages = [{ items: [check, manual, fill(3, { closeDiffPct: 0.4 }), fill(2, { closeDiffPct: -0.3 }), fill(1, {}), fill(0, { symbol: '005930', priceUsd: undefined })], next: null }]
    gw.fills = { count: 5, since: '2000-01-03', meanDiffPct: 0.1, meanCloseDiffPct: 0.25, assumedSlipPct: 1 }
    await start(page, gw)
    await goTab(page, 'log')
    const rows = page.getByTestId('log-row')
    await expect(rows.nth(0)).not.toContainText('종가')
    await expect(rows.nth(1)).toContainText('종가 대비 −0.98%')
    await expect(rows.nth(2)).toContainText('종가 대비 +0.40%')
    await expect(rows.nth(2).locator('.tone-up')).not.toHaveCount(0)
    await expect(rows.nth(3)).toContainText('종가 대비 −0.30%')
    await expect(rows.nth(3).locator('.tone-down')).not.toHaveCount(0)
    await expect(rows.nth(4)).toContainText('종가 전')
    // A Korean fill is not compared with a close, so none is waited for (#194).
    await expect(rows.nth(5)).toContainText('005930')
    await expect(rows.nth(5)).not.toContainText('종가')
    await expect(page.getByTestId('fills-summary')).toContainText('종가 대비 평균 차이')
    await expect(page.getByTestId('fills-summary')).toContainText('+0.25%')
  })

  test('says when there are no fills yet', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'log')
    await expect(page.getByTestId('fills-summary')).toContainText('체결')
    await expect(page.getByTestId('fills-summary')).toContainText('아직')
  })

  test('reads older rows with the cursor the gateway gave, and filters by kind', async ({ page }) => {
    const gw = freshGateway()
    const row = (seq: number) => ({ seq, at: '2000-01-03T14:30:00.000Z', kind: 'RECONCILE', code: 'OK' })
    gw.logPages = [
      { items: [row(9), row(8)], next: 8 },
      { items: [row(7)], next: null },
      { items: [], next: null },
    ]
    await start(page, gw)
    await goTab(page, 'log')
    await expect(page.getByTestId('log-row')).toHaveCount(2)
    await page.getByTestId('log-more').click()
    await expect(page.getByTestId('log-row')).toHaveCount(3)
    await expect(page.getByTestId('log-more')).toHaveCount(0)
    expect(callsTo(gw, 'GET', '/api/v1/log').map((c) => c.query)).toEqual(['', '?before=8'])
    await page.getByTestId('log-kind').selectOption('HALT')
    await expect.poll(() => callsTo(gw, 'GET', '/api/v1/log').at(-1)!.query).toBe('?kind=HALT')
    await expect(page.getByTestId('log-empty')).toBeVisible()
  })

  test('shows the ledger state', async ({ page }) => {
    const gw = freshGateway()
    gw.status = { ...gw.status, ledger: { ...gw.status.ledger, chainOk: false } }
    await start(page, gw)
    await goTab(page, 'log')
    await expect(page.getByTestId('ledger-state')).toContainText('확인 필요')
  })
})

test.describe('session and routes', () => {
  test('a session that ends while the app is open brings the login screen on the next read', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home')).toBeVisible()
    gw.session = false
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('login')).toBeVisible()
  })

  test('a notification link opens the screen it names, and the tabs keep the address in step', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw, '#/rebalance')
    await expect(page.getByTestId('rebalance')).toBeVisible()
    await expect(page.getByTestId('tab-rebalance')).toHaveAttribute('aria-current', 'page')
    await goTab(page, 'home')
    await expect(page).toHaveURL(/#\/home$/)
    await page.getByTestId('tab-lab').click()
    await expect(page.getByTestId('display')).toBeVisible()
    await page.goBack()
    await expect(page.getByTestId('home')).toBeVisible()
  })

  test('the address keeps the tab a notification opened, and Back from the first tab change returns to the lab', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw, '#/rebalance')
    await expect(page.getByTestId('rebalance')).toBeVisible()
    // The lab's store clears a hash it does not know; the tab must still be in the address afterwards.
    await page.waitForTimeout(200)
    expect(new URL(page.url()).hash).toBe('#/rebalance')
    await page.reload()
    await expect(page.getByTestId('rebalance')).toBeVisible()
  })

  test('Back from a tab opened at the bare address returns to the lab', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('home')).toBeVisible()
    await page.goBack()
    await expect(page.getByTestId('display')).toBeVisible()
    await expect(page.getByTestId('tab-lab')).toHaveAttribute('aria-current', 'page')
  })
})

test.describe('notifications', () => {
  test.beforeEach(async ({ page }) => {
    await stubPush(page)
  })

  test('turning notifications on registers the worker, subscribes with the key from the gateway and sends the subscription', async ({ page }) => {
    const gw = freshGateway()
    gw.pushKey = PUSH_KEY
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('push-state')).toContainText('꺼짐')
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-state')).toContainText('켜짐')

    const subscribed = await page.evaluate(() => (window as unknown as { __subscribed: { userVisibleOnly: boolean; keyLength: number; firstByte: number }[] }).__subscribed)
    expect(subscribed).toHaveLength(1)
    expect(subscribed[0]!.userVisibleOnly).toBe(true)
    expect(subscribed[0]!.keyLength).toBe(65)
    expect(subscribed[0]!.firstByte).toBe(4)
    const sent = callsTo(gw, 'POST', '/api/v1/push/subscribe')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toEqual({ endpoint: 'https://push.test/endpoint', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } })
    expect(sent[0]!.headers['x-pbl-request']).toBe('1')
    expect(callsTo(gw, 'GET', '/api/v1/push/key')).toHaveLength(1)
    const script = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL ?? null)
    expect(script).toMatch(/\/sw\.js$/)
  })

  test('without a key at the gateway it says notifications are not available and subscribes to nothing', async ({ page }) => {
    const gw = freshGateway()
    gw.pushKey = null
    await start(page, gw)
    await goTab(page, 'home')
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-error')).toContainText('키')
    expect(callsTo(gw, 'POST', '/api/v1/push/subscribe')).toHaveLength(0)
  })

  test('the lab does not register a worker', async ({ page }) => {
    const gw = freshGateway()
    await start(page, gw)
    await page.waitForTimeout(500)
    const count = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
    expect(count).toBe(0)
  })
})

test.describe('phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  // The phone's screens are the home (which the rebalance address opens too) and the log, with 내 메뉴 over them.
  async function checkScreens(page: Page, gw: FakeGateway, label: string): Promise<void> {
    await start(page, gw)
    for (const id of ['home', 'rebalance', 'log'] as const) {
      await goTab(page, id)
      await expect(page.getByTestId(id === 'log' ? 'log' : 'home')).toBeVisible()
      await page.waitForTimeout(150)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label} ${id} page`).toBe(true)
      expect(await overflowOffenders(page), `${label} ${id}`).toEqual([])
    }
  }

  test('has no sideways scroll on the screens', async ({ page }) => {
    await checkScreens(page, freshGateway(), 'light')
  })

  test('has no sideways scroll in the dark theme or with long values', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    const gw = freshGateway()
    gw.account.totalUsd = '123456789012.345678'
    gw.account.totalKrw = '123456789012345.67'
    gw.plan.plan.legs = [0, 1, 2, 3].map((i) => ({ ...gw.plan.plan.legs[0], legNo: i + 1, symbol: `LONGNAME${i}.X`, estNotionalUsd: '1234567.89', limitPriceUsd: '12345.67' }))
    gw.logPages = [{ items: Array.from({ length: 6 }, (_, i) => ({ seq: 10 - i, at: '2000-01-03T14:30:00.000Z', kind: 'UNKNOWN_KIND_WITH_A_LONG_NAME', code: 'SOME_VERY_LONG_CODE_NAME_HERE', symbol: 'LONGNAME0.X', side: 'BUY', qty: 12345, priceUsd: '12345.67', diffPct: -0.12 })), next: null }]
    await checkScreens(page, gw, 'dark')
  })

  test('has no sideways scroll on the login screen or in the target window', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    await start(page, gw)
    await goTab(page, 'home')
    await expect(page.getByTestId('login')).toBeVisible()
    expect(await overflowOffenders(page), 'login').toEqual([])
    gw.session = true
    await page.getByTestId('tab-lab').click()
    await goTab(page, 'home')
    await page.getByTestId('phone-menu-open').click()
    await page.getByTestId('phone-menu-target').getByRole('button').click()
    await page.getByTestId('target-open').click()
    await expect(page.getByTestId('target-dialog')).toBeVisible()
    await page.getByTestId('target-add').click()
    expect(await overflowOffenders(page), 'target dialog').toEqual([])
    const small = await page.evaluate(() =>
      // The mark of a "?" is 16px by design; it takes the press in a 44px area (help-tips.spec.ts).
      [...document.querySelectorAll('dialog[open] button:not(.tip__btn), dialog[open] input:not([type=checkbox]), dialog[open] select, dialog[open] summary')]
        .map((el) => ({ name: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)}`, h: (el.closest('.field__box') ?? el).getBoundingClientRect().height }))
        .filter((e) => e.h < 43.5),
    )
    expect(small, 'target dialog controls').toEqual([])
  })

  test('everything pressed is at least 44px tall', async ({ page }) => {
    await start(page, freshGateway())
    for (const id of ['home', 'log'] as const) {
      await goTab(page, id)
      await page.waitForTimeout(150)
      const pressed = await page.evaluate(() =>
        // The mark of a "?" is 16px by design; it takes the press in a 44px area (help-tips.spec.ts).
        [...document.querySelectorAll('.acct button:not(.tip__btn), .acct input, .acct select, .acct summary')]
          .filter((el) => el.getBoundingClientRect().width > 0 && !el.closest('dialog:not([open])'))
          // A text input is pressed through the box around it.
          .map((el) => ({ name: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)}`, h: (el.closest('.field__box') ?? el).getBoundingClientRect().height })),
      )
      expect(pressed.length, `${id} has controls to measure`).toBeGreaterThan(0)
      expect(pressed.filter((e) => e.h < 43.5), id).toEqual([])
    }
  })
})

// The policy the gateway sends with every response (crates/pbl-gateway/src/http.rs `CSP`, docs/CONTRACT.md §8.12 W6).
const GATEWAY_CSP =
  "default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

test.describe('under the gateway policy', () => {
  // A request still in route.fetch when the test ends would otherwise fail with "Test ended" (friction log F29).
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  async function underPolicy(page: Page, gw: FakeGateway): Promise<void> {
    await page.addInitScript(() => {
      const w = window as unknown as { __csp: string[]; __theme: { at: string; rootParsed: boolean } | null }
      w.__csp = []
      w.__theme = null
      document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${(e.sample ?? '').slice(0, 40)}`))
      // When the saved theme is first written to <html>, is the page body (and so the first paint) still to come?
      new MutationObserver(() => {
        w.__theme ??= { at: String(document.documentElement.getAttribute('data-theme')), rootParsed: document.getElementById('root') !== null }
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] }) // <html> may not exist yet
    })
    await useGateway(page, gw)
    // Registered after the gateway route, so it runs first: app files get the header, API and data requests pass on.
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path.startsWith('/api/') || path.startsWith('/data/')) return route.fallback()
      const response = await route.fetch()
      return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': GATEWAY_CSP } })
    })
  }

  test('the account screens, the target window and the worker break none of its rules', async ({ page }) => {
    const gw = freshGateway()
    gw.pushKey = PUSH_KEY
    await stubPush(page)
    await underPolicy(page, gw)
    await page.goto('/')
    await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
    await goTab(page, 'home')
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('curve')).toBeVisible()
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-state')).toContainText('켜짐')
    await page.getByTestId('target-open').click()
    await expect(page.getByTestId('target-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await goTab(page, 'rebalance')
    await expect(page.getByTestId('plan')).toBeVisible()
    await goTab(page, 'log')
    await expect(page.getByTestId('log-row').first()).toBeVisible()
    // Nothing is blocked, the theme script included: it is a file of the same origin, not an inline script.
    expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([])
  })

  test('the saved theme is on the page before the body is parsed, so the first paint has it', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('pbl.theme', 'dark'))
    await page.emulateMedia({ colorScheme: 'light' })
    await underPolicy(page, freshGateway())
    await page.goto('/')
    await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
    const theme = await page.evaluate(() => (window as unknown as { __theme: { at: string; rootParsed: boolean } | null }).__theme)
    expect(theme).toEqual({ at: 'dark', rootParsed: false })
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('dark')
    expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([])
  })
})
