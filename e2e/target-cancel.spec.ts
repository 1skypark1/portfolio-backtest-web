// The cancel of a waiting target change when answers hang, fail, arrive late or out of order (#224), the same on the phone
// (내 메뉴 › 목표 비중) and on the wide home. Fake gateway (synthetic examples) only; the order of the answers is the test's.

import type { Page } from '@playwright/test'
import { addVirtualAuthenticator, callsTo, freshGateway, openGateway, type FakeGateway } from './fixtures/account/gateway'
import { held } from './fixtures/account/held'
import { comeBack, expect, goTab, test } from './fixtures'

const CHANGED = '대기 중인 변경이 바뀌었습니다'
const LOST = 'Mac에 연결하지 못했습니다'
const ACCEPTED = '목표 변경 취소 요청은 받아들여졌습니다. 아직 상태를 읽지 못했습니다'
const REFUSED = '목표 변경을 취소하지 못했습니다. 로그인이 끝났습니다. 다시 로그인하세요'
const OLD_LOGIN = '앞선 로그인에서 보낸 변경 취소는 되지 않았습니다'

/** Opens the question about the waiting change, where this width has it. */
async function ask(page: Page, width: number): Promise<void> {
  if (width < 768) {
    await page.getByTestId('phone-menu-open').click()
    await page.getByTestId('phone-menu-target').getByRole('button').click()
  } else await goTab(page, 'home')
  await page.getByTestId('target-cancel').click()
  await expect(page.getByTestId('target-keep')).toBeFocused()
}

const heldCancels = (page: Page) => held(page, '**/api/v1/target/pending?*', 'DELETE')

/** The question is answered with a cancel that has no answer. */
async function sendHeldCancel(page: Page, width: number) {
  const cancels = await heldCancels(page)
  await ask(page, width)
  await page.getByTestId('target-cancel-confirm').click()
  await expect.poll(cancels.count).toBe(1)
  return cancels
}

/** Another change takes the place of the one that waits, as the gateway then has it. */
function replace(gw: FakeGateway): void {
  const pending = { ...gw.target.pending, targetHashPrefix: 'feedfeed', effectiveAt: '2000-01-07T14:30:00.000Z', assets: [{ symbol: 'NEW', weightBp: 10000 }] }
  gw.target = { ...gw.target, pending }
  gw.status = { ...gw.status, targetPending: { effectiveAt: pending.effectiveAt } }
}

/** Signed in with a passkey, so that the test can log in again later. */
async function signIn(page: Page, gw: FakeGateway): Promise<void> {
  gw.session = false
  await addVirtualAuthenticator(page)
  await openGateway(page, gw)
  await goTab(page, 'home')
  await page.getByTestId('enroll-code').fill('a1b2c3d4')
  await page.getByTestId('enroll-button').click()
  await page.getByTestId('login-button').click()
  await expect(page.getByTestId('home')).toBeVisible()
}

for (const width of [390, 768]) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height: 844 } })

    /** Where the focus goes that went away with the question. */
    const settled = width < 768 ? '.settings__title' : '[data-testid="home-status"]'
    /** The change that took its place is drawn. */
    async function readsNew(page: Page): Promise<void> {
      await expect(page.getByTestId('target-pending')).toContainText('NEW')
      // The phone's sheet puts it there only as the cancel is answered.
      if (width >= 768) await expect(page.locator(`${settled}:focus`)).toHaveCount(1)
    }

    /** The words stand where the question was, which is closed. */
    async function saysChanged(page: Page, focus: string): Promise<void> {
      await page.waitForTimeout(300)
      await expect(page.getByTestId('action-error')).toContainText(CHANGED)
      await expect(page.getByTestId('action-error')).not.toContainText(LOST)
      await expect(page.getByTestId('target-pending')).toContainText('NEW')
      await expect(page.getByTestId('target-cancel-confirm')).toHaveCount(0)
      await expect(page.locator(`${focus}:focus`)).toHaveCount(1)
    }

    test('a refusal is still said when the newer request is lost', async ({ page }) => {
      await page.clock.install()
      const gw = freshGateway()
      await openGateway(page, gw)
      const cancels = await sendHeldCancel(page, width)
      await page.clock.fastForward(8_000)
      await page.getByTestId('target-cancel-confirm').click()
      await expect.poll(cancels.count).toBe(2)
      replace(gw)
      await cancels.take(0)
      await readsNew(page)
      await cancels.lose(1)
      // On the phone as after any refusal: the button that asks again.
      await saysChanged(page, width < 768 ? '[data-testid="target-cancel"]' : settled)
    })

    test('a change read on the return to the app is still said when the cancel is lost', async ({ page }) => {
      const gw = freshGateway()
      await openGateway(page, gw)
      const cancels = await sendHeldCancel(page, width)
      replace(gw)
      await comeBack(page)
      await readsNew(page)
      await cancels.lose(0)
      await saysChanged(page, settled)
    })

    test('a change that was read is still said when the target cannot be read again and the cancel is lost', async ({ page }) => {
      const gw = freshGateway()
      await openGateway(page, gw)
      const cancels = await sendHeldCancel(page, width)
      replace(gw)
      await comeBack(page)
      await readsNew(page)
      gw.force.set('GET /api/v1/target', { status: 500 })
      gw.status = { ...gw.status, ledger: { ...gw.status.ledger, headSeq: gw.status.ledger.headSeq + 1 } }
      await comeBack(page)
      await expect(page.getByText('Mac이 오류를 돌려주었습니다(HTTP_500).')).toBeVisible()
      await cancels.lose(0)
      await expect(page.getByTestId('action-error')).toContainText(CHANGED)
    })

    test('a slow cancel that is lost leaves the question about the change that took its place', async ({ page }) => {
      await page.clock.install()
      const gw = freshGateway()
      await openGateway(page, gw)
      const cancels = await sendHeldCancel(page, width)
      replace(gw)
      await comeBack(page)
      await expect(page.getByTestId('target-pending')).toContainText('NEW')
      await page.clock.fastForward(8_000)
      await expect(page.getByTestId('action-error')).toContainText(CHANGED)
      await page.getByTestId('target-cancel').click()
      await expect(page.getByTestId('target-keep')).toBeFocused()
      await cancels.lose(0)
      await page.waitForTimeout(300)
      await expect(page.getByTestId('action-error')).toContainText(CHANGED)
      await expect(page.getByTestId('target-cancel-confirm')).toBeVisible()
      await expect(page.getByTestId('target-keep')).toBeFocused()
    })

    test('a cancel that was taken is said once the status has not answered for long, until it does', async ({ page }) => {
      await page.clock.install()
      const gw = freshGateway()
      await openGateway(page, gw)
      await ask(page, width)
      const reads = await held(page, '**/api/v1/status')
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      await expect.poll(reads.count).toBeGreaterThan(0)
      const line = page.getByTestId('cancel-accepted')
      await page.clock.fastForward(7_000)
      await expect(line).toHaveCount(0)
      await page.clock.fastForward(1_500)
      await expect(line).toContainText(ACCEPTED)
      await expect(page.getByTestId('target-open')).toBeFocused()
      await reads.open()
      await expect(line).toHaveCount(0)
    })

    test('a cancel taken after its screen was left is said in one line, however long the status has no answer', async ({ page }) => {
      await page.clock.install()
      const gw = freshGateway()
      await openGateway(page, gw)
      const cancels = await sendHeldCancel(page, width)
      await page.clock.fastForward(8_000)
      if (width < 768) await page.getByTestId('phone-menu').getByRole('button', { name: '닫기', exact: true }).click()
      else await goTab(page, 'market')
      await held(page, '**/api/v1/status')
      await cancels.take(0)
      await expect(page.getByTestId('said-cancel')).toContainText('목표 변경을 취소했습니다')
      await page.clock.fastForward(9_000)
      await page.waitForTimeout(300)
      await expect(page.getByTestId('said-cancel')).toHaveCount(1)
      await expect(page.getByTestId('cancel-accepted')).toHaveCount(0)
    })

    test('a cancel whose status is read at once draws no line', async ({ page }) => {
      await page.clock.install()
      const gw = freshGateway()
      await openGateway(page, gw)
      await ask(page, width)
      await page.evaluate(() => {
        const seen = window as unknown as { seen: number }
        seen.seen = 0
        new MutationObserver(() => {
          if (document.querySelector('[data-testid="cancel-accepted"]')) seen.seen += 1
        }).observe(document.body, { childList: true, subtree: true })
      })
      const reads = callsTo(gw, 'GET', '/api/v1/status').length
      await page.getByTestId('target-cancel-confirm').click()
      await expect(page.getByTestId('target-pending')).toHaveCount(0)
      await expect.poll(() => callsTo(gw, 'GET', '/api/v1/status').length).toBeGreaterThan(reads)
      await page.waitForTimeout(300)
      await page.clock.fastForward(9_000)
      await page.waitForTimeout(300)
      expect(await page.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0)
    })

    test('the refusal of an earlier login says so once another login is open', async ({ page }) => {
      const gw = freshGateway()
      await signIn(page, gw)
      const cancels = await sendHeldCancel(page, width)
      gw.session = false
      await comeBack(page)
      await page.getByTestId('login-button').click()
      await expect(page.getByTestId('home')).toBeVisible()
      await cancels.refuse(0)
      const said = page.getByTestId('said-cancel')
      await expect(said).toContainText(OLD_LOGIN)
      await expect(said).not.toContainText('다시 로그인하세요')
    })

    test('a refusal said on the log-in screen is the earlier login’s once logged in again', async ({ page }) => {
      const gw = freshGateway()
      await signIn(page, gw)
      const cancels = await sendHeldCancel(page, width)
      gw.session = false
      await cancels.refuse(0)
      const said = page.getByTestId('said-cancel')
      await expect(said).toContainText(REFUSED)
      await page.getByTestId('login-button').click()
      await expect(page.getByTestId('home')).toBeVisible()
      await expect(said).toContainText(OLD_LOGIN)
      await expect(said).not.toContainText('다시 로그인하세요')
    })
  })
}

test('a refusal that arrives after the wide home was left says to log in until that session was seen to end and another is open', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 })
  const gw = freshGateway()
  await signIn(page, gw)
  const cancels = await sendHeldCancel(page, 768)
  // Nothing here has a session any more, so nothing says that it ended.
  await goTab(page, 'market')
  gw.session = false
  await cancels.refuse(0)
  const said = page.getByTestId('said-cancel')
  await expect(said).toContainText(REFUSED)
  await goTab(page, 'home')
  await expect(page.getByTestId('login')).toBeVisible()
  await expect(said).toContainText(REFUSED)
  await page.getByTestId('login-button').click()
  await expect(page.getByTestId('home')).toBeVisible()
  await expect(said).toContainText(OLD_LOGIN)
  await expect(said).not.toContainText('다시 로그인하세요')
})

test('on the wide home a cancel is neither sent nor kept while log out is on its way', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 })
  const gw = freshGateway()
  await openGateway(page, gw)
  await ask(page, 768)
  const outs = await held(page, '**/api/v1/auth/logout', 'POST')
  await page.getByTestId('logout').click()
  await expect.poll(outs.count).toBe(1)
  for (const id of ['target-cancel-confirm', 'target-keep']) {
    await expect(page.getByTestId(id)).toHaveAttribute('aria-disabled', 'true')
    await page.getByTestId(id).click({ force: true })
    await expect(page.getByTestId('target-cancel-confirm')).toBeVisible()
  }
  expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(0)
  // The log out failed: the question can be answered again.
  await outs.fail(0)
  await expect(page.getByTestId('action-error')).toBeVisible()
  await page.getByTestId('target-keep').click()
  await expect(page.getByTestId('target-cancel')).toBeFocused()
})
