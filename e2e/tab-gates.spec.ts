// Each tab has its own gate (#23, spec X4): when the backtest dataset or the wasm engine fails, only the lab shows the
// failure. The account tabs (a phone notification opens #/rebalance) and the market tab still open.

import type { Page } from '@playwright/test'
import { encodeShareHash } from '../src/state/config'
import { defaultState } from '../src/state/defaults'
import { configFrom } from '../src/state/store'
import { expect, test } from './fixtures'

const OPEN_WITHOUT_LAB = ['#/rebalance', '#/home', '#/market'] as const

async function openEachTab(page: Page, failure: string): Promise<void> {
  for (const hash of OPEN_WITHOUT_LAB) {
    await page.goto(`/${hash}`)
    await page.reload()
    if (hash === '#/market') await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    else await expect(page.getByTestId('account')).toBeAttached({ timeout: 20_000 })
    await expect(page.getByTestId(`tab-${hash.slice(2)}`)).toHaveAttribute('aria-current', 'page')
    // The lab has failed by now (its screen is in the page), and it is behind the other tab, not on it.
    await expect(page.getByTestId(failure)).toBeAttached({ timeout: 20_000 })
    await expect(page.getByTestId(hash === '#/market' ? 'market-table' : 'account')).toBeVisible()
    await expect(page.locator('[data-testid="missing-data"]:visible, [data-testid="unreached"]:visible, [data-testid="unavailable"]:visible')).toHaveCount(0)
  }
}

test('a dataset that cannot be read fails only the lab tab', async ({ page }) => {
  await page.route('**/data/dataset.json', (route) => route.fulfill({ status: 500, body: 'down' }))
  // An error of the server is a file that was not received, not a file that is not there.
  await openEachTab(page, 'unreached')
  await page.goto('/#/lab')
  await expect(page.getByTestId('unreached')).toBeVisible({ timeout: 20_000 })
})

test('a wasm engine that cannot start fails only the lab tab', async ({ page }) => {
  await page.route('**/*.wasm', (route) => route.abort())
  await openEachTab(page, 'unavailable')
  await page.goto('/#/lab')
  await expect(page.getByTestId('unavailable')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('unavailable')).toHaveAttribute('data-kind', 'engine')
})

test('a shared lab link loads its configuration, opening on the lab or on another tab', async ({ page }) => {
  const config = configFrom(defaultState())
  const named = { ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '공유받은 구성' } : p)) }
  const link = encodeShareHash(named)
  for (const hash of [link, `#/market?config=${link.slice('#config='.length)}`]) {
    await page.goto('/')
    await page.evaluate(() => localStorage.clear())
    await page.goto('about:blank') // a hash-only change would not load the page again
    await page.goto(`/${hash}`)
    await page.waitForSelector('[data-testid="display"]', { state: 'attached', timeout: 20_000 })
    await expect(page.getByTestId('portfolio-name').first()).toHaveValue('공유받은 구성', { timeout: 20_000 })
  }
})

test('a share link opened while the lab is showing is applied once', async ({ page }) => {
  const config = configFrom(defaultState())
  const link = encodeShareHash({ ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '뒤늦은 공유' } : p)) })
  await page.goto('/')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await page.evaluate((hash) => void (window.location.hash = hash), link)
  await expect(page.getByTestId('portfolio-name').first()).toHaveValue('뒤늦은 공유', { timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('')
})

test('the lab failure screen scrolls inside the lab pane on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 })
  await page.route('**/data/dataset.json', (route) => route.fulfill({ status: 200, body: '{"truncated":' }))
  await page.goto('/#/lab')
  const failure = page.getByTestId('missing-data')
  await expect(failure).toBeVisible({ timeout: 20_000 })
  const box = await failure.boundingBox()
  const nav = await page.getByTestId('nav').boundingBox()
  expect(box!.y + box!.height).toBeLessThanOrEqual(nav!.y + 1)
})
