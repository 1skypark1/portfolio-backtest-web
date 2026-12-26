// 내 메뉴 on a phone (#159): the log, the target, the extra funds, the notification, the settings, the ledger, halting and
// signing out. Fake gateway (synthetic examples) only.

import type { Page } from '@playwright/test'
import { callsTo, freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { setHalted } from './fixtures/account/halted'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

async function open(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

const focused = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-testid]:not(dialog):not([data-testid="app"])')?.getAttribute('data-testid') ?? document.activeElement?.tagName)
const row = (page: Page, id: string) => page.getByTestId(id).getByRole('button')
const menu = (page: Page) => page.getByTestId('phone-menu')
const openMenu = async (page: Page) => {
  await page.getByTestId('phone-menu-open').click()
  await expect(menu(page)).toBeVisible()
}

test('holds everything, and closing gives the focus back to the button that opened it', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  for (const id of ['log', 'target', 'contribution', 'settings', 'halt', 'logout']) await expect(row(page, `phone-menu-${id}`)).toBeVisible()
  await expect(menu(page).getByTestId('push')).toBeVisible()
  await expect(menu(page).getByTestId('menu-ledger')).toContainText('정상')
  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  expect(await focused(page)).toBe('phone-menu-open')
})

test('each sheet on the menu gives the focus back to its row', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  for (const [id, sheet] of [['target', 'target-sheet'], ['contribution', 'contribution-sheet'], ['halt', 'halt-sheet'], ['settings', 'settings']] as const) {
    await row(page, `phone-menu-${id}`).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(sheet)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId(sheet)).toBeHidden()
    expect(await focused(page), id).toBe(`phone-menu-${id}`)
    await expect(menu(page)).toBeVisible()
  }
})

test('extra funds: typing survives the plan arriving late (F66)', async ({ page }) => {
  const gw = freshGateway()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await useGateway(page, gw)
  await page.route('**/api/v1/plans/current', async (route) => {
    await held
    await route.fallback()
  })
  await page.goto('/')
  await openMenu(page)
  await row(page, 'phone-menu-contribution').click()
  const input = page.getByTestId('contribution-usd')
  await input.click()
  await page.keyboard.type('12')
  release()
  await expect(page.getByTestId('leg-row').first()).toBeAttached()
  await page.keyboard.type('3')
  await expect(input).toHaveValue('123')
  await expect(input).toBeFocused()
  await page.getByTestId('contribution-submit').click()
  await expect(page.getByTestId('contribution-result')).toContainText('123')
})

test('halting asks once more, says what stays and where it resumes, and then shows who, when and the code', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await expect(row(page, 'phone-menu-halt')).toContainText('주문 정지')
  await row(page, 'phone-menu-halt').click()
  const sheet = page.getByTestId('halt-sheet')
  await expect(sheet).toContainText('이미 낸 주문은 토스에 그대로 남습니다')
  await expect(sheet).toContainText('재개는 Mac에서만')
  await sheet.getByRole('button', { name: '닫기', exact: true }).click()
  expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(0)
  expect(await focused(page)).toBe('phone-menu-halt')
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(sheet).toBeHidden()
  const halted = page.getByTestId('menu-halted')
  await expect(halted).toContainText('정지한 쪽: 폰')
  await expect(halted).toContainText('OWNER_HALT')
  await expect.poll(() => focused(page)).toBe('menu-halted')
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
  expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(1)
})

test('a halt that fails says so and stays in the question', async ({ page }) => {
  const gw = freshGateway()
  gw.force.set('POST /api/v1/halt', { status: 500 })
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-halt').click()
  await page.getByTestId('halt-confirm').click()
  await expect(page.getByTestId('halt-sheet').getByTestId('action-error')).toBeVisible()
})

test('a waiting target change is on the home, and is cancelled or kept from its sheet', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  const notice = page.getByTestId('home-target-pending')
  await notice.click()
  const sheet = page.getByTestId('target-sheet')
  await expect(sheet).toContainText('적용 중')
  await page.getByTestId('target-cancel').click()
  await expect.poll(() => focused(page)).toBe('target-keep')
  await page.getByTestId('target-keep').click()
  await expect.poll(() => focused(page)).toBe('target-cancel')
  await page.getByTestId('target-cancel').click()
  await page.getByTestId('target-cancel-confirm').click()
  await expect(page.getByTestId('target-pending')).toHaveCount(0)
  await expect.poll(() => focused(page)).toBe('target-open')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect.poll(() => focused(page)).toBe('home-status')
  expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(1)
})

test('the target window opens from the sheet and closes back to its button, and names where to cancel', async ({ page }) => {
  await open(page, freshGateway())
  await openMenu(page)
  await row(page, 'phone-menu-target').click()
  await page.getByTestId('target-open').click()
  const dialog = page.getByTestId('target-dialog')
  await dialog.getByRole('button', { name: '목표 변경 설명' }).click()
  await expect(page.locator('.tip__pop')).toContainText('내 메뉴 › 목표 비중에서 취소')
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(await focused(page)).toBe('target-open')
})

test('signing out leaves the login screen, the menu with the settings, and the focus on its button', async ({ page }) => {
  const gw = freshGateway()
  await open(page, gw)
  await openMenu(page)
  await row(page, 'phone-menu-logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
  await expect(menu(page)).toBeHidden()
  await expect.poll(() => focused(page)).toBe('phone-menu-open')
  await openMenu(page)
  await expect(row(page, 'phone-menu-settings')).toBeVisible()
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
})

test('a ledger that needs a look is on the home and in the menu', async ({ page }) => {
  const gw = freshGateway()
  gw.status = { ...gw.status, ledger: { ...gw.status.ledger, reconcileOk: false } }
  await open(page, gw)
  await page.getByTestId('home-ledger').click()
  await expect(page.getByTestId('menu-ledger')).toContainText('확인 필요')
})

for (const width of [320, 390, 402]) {
  test(`the menu and its sheets do not overflow sideways and every press area is 44px at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const gw = freshGateway()
    gw.target = JSON.parse(JSON.stringify(examples.target))
    await open(page, gw)
    const small = () =>
      page.evaluate(() =>
        // The mark of a "?" is 16px by design; it takes the press in a 44px area (help-tips.spec.ts).
        [...document.querySelectorAll('dialog[open] button:not(.tip__btn), dialog[open] input, dialog[open] select, dialog[open] summary')]
          .map((el) => ({ name: el.textContent, h: (el.closest('.field__box') ?? el).getBoundingClientRect().height }))
          .filter((e) => e.h > 0 && e.h < 43.5),
      )
    await openMenu(page)
    expect(await overflowOffenders(page), 'menu').toEqual([])
    expect(await small(), 'menu').toEqual([])
    for (const [id, sheet] of [['target', 'target-sheet'], ['contribution', 'contribution-sheet'], ['halt', 'halt-sheet']] as const) {
      await row(page, `phone-menu-${id}`).click()
      await expect(page.getByTestId(sheet)).toBeVisible()
      expect(await overflowOffenders(page), id).toEqual([])
      expect(await small(), id).toEqual([])
      await page.keyboard.press('Escape')
    }
  })
}

test('a halted menu keeps no halt row', async ({ page }) => {
  const gw = freshGateway()
  setHalted(gw, { haltedBy: 'owner-mac' })
  await open(page, gw, '#/log')
  await openMenu(page)
  await expect(page.getByTestId('menu-halted')).toContainText('정지한 쪽: Mac')
  await expect(page.getByTestId('phone-menu-halt')).toHaveCount(0)
})
