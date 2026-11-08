// A session that ends while the owner is on Home: the next action sends them to the login screen (X5). Kept apart from
// account.spec.ts, which is not touched. Same fake gateway and synthetic examples; no real gateway is involved.

import type { Page } from '@playwright/test'
import { addVirtualAuthenticator, callsTo, freshGateway, useGateway, type FakeGateway } from './fixtures/account/gateway'
import { expect, test } from './fixtures'

async function openHome(page: Page, gw: FakeGateway): Promise<void> {
  await useGateway(page, gw)
  await page.goto('/')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  await page.getByTestId('tab-home').click()
  // Everything Home reads has come back, so the next call to the gateway is the owner's action.
  await expect(page.getByTestId('home-total')).toBeVisible()
  await expect(page.getByTestId('target-pending')).toBeVisible()
  await expect(page.getByTestId('home-status')).not.toHaveAttribute('data-state', 'unknown')
}

async function expectLogin(page: Page): Promise<void> {
  await expect(page.getByTestId('login')).toBeVisible()
  await expect(page.getByTestId('login-expired')).toBeVisible()
  await expect(page.getByTestId('home')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('SESSION_REQUIRED')
  await expect(page.getByTestId('action-error')).toHaveCount(0)
}

test.describe('the session ends while Home is open', () => {
  test('halting goes to the login screen, not to an error code', async ({ page }) => {
    const gw = freshGateway()
    await openHome(page, gw)
    gw.session = false
    await page.getByTestId('halt-button').click()
    await page.getByTestId('halt-confirm').click()
    await expectLogin(page)
    expect(callsTo(gw, 'POST', '/api/v1/halt')).toHaveLength(1)
  })

  test('cancelling the waiting target goes to the login screen', async ({ page }) => {
    const gw = freshGateway()
    await openHome(page, gw)
    gw.session = false
    await page.getByTestId('target-cancel').click()
    await page.getByTestId('target-cancel-confirm').click()
    await expectLogin(page)
    expect(callsTo(gw, 'DELETE', '/api/v1/target/pending')).toHaveLength(1)
  })
})

test.describe('the session ends while Rebalance is open', () => {
  test('skipping the plan goes to the login screen, not to an error code', async ({ page }) => {
    const gw = freshGateway()
    await useGateway(page, gw)
    await page.goto('/')
    const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
    test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
    await page.getByTestId('tab-rebalance').click()
    await expect(page.getByTestId('plan')).toBeVisible()
    gw.session = false
    await page.getByTestId('skip-button').click()
    await page.getByTestId('skip-confirm').click()
    await expect(page.getByTestId('login')).toBeVisible()
    await expect(page.getByTestId('login-expired')).toBeVisible()
    await expect(page.locator('body')).not.toContainText('SESSION_REQUIRED')
    expect(gw.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/skip'))).toHaveLength(1)
  })
})

test.describe('the session ends while a target change is confirmed (#26)', () => {
  test('confirming the target goes to the login screen, not to "signature rejected"', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    await addVirtualAuthenticator(page)
    await useGateway(page, gw)
    await page.goto('/')
    const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
    test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
    await page.getByTestId('tab-home').click()
    await page.getByTestId('enroll-code').fill('a1b2c3d4')
    await page.getByTestId('enroll-button').click()
    await page.getByTestId('login-button').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.getByTestId('target-open').click()
    await page.getByTestId('target-weight').nth(0).fill('50')
    await page.getByTestId('target-weight').nth(1).fill('50')
    // the session ends while the dialog is open
    gw.session = false
    await page.getByTestId('target-submit').click()
    await expectLogin(page)
    await expect(page.locator('body')).not.toContainText('패스키 서명이 받아들여지지 않았습니다')
    expect(callsTo(gw, 'POST', '/api/v1/target')).toHaveLength(0)
  })

  test('a rejected signature with the session still open keeps the session and says so', async ({ page }) => {
    const gw = freshGateway()
    gw.session = false
    await addVirtualAuthenticator(page)
    await useGateway(page, gw)
    await page.goto('/')
    const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
    test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
    await page.getByTestId('tab-home').click()
    await page.getByTestId('enroll-code').fill('a1b2c3d4')
    await page.getByTestId('enroll-button').click()
    await page.getByTestId('login-button').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.getByTestId('target-open').click()
    await page.getByTestId('target-weight').nth(0).fill('50')
    await page.getByTestId('target-weight').nth(1).fill('50')
    gw.force.set('POST /api/v1/auth/verify', { status: 401, body: { error: 'SESSION_REQUIRED' } })
    await page.getByTestId('target-submit').click()
    await expect(page.getByTestId('target-dialog')).toContainText('패스키 서명이 받아들여지지 않았습니다')
    await expect(page.getByTestId('login')).toHaveCount(0)
  })
})
