// Each tab has its own gate (#23, spec X4): when the backtest dataset or the wasm engine fails, only the lab shows the
// failure. The account tabs (a phone notification opens #/rebalance) and the market tab still open.

import type { Page } from '@playwright/test'
import { encodeShareHash, HASH_KEY, serializeConfig } from '../src/state/config'
import { defaultState } from '../src/state/defaults'
import { serializeState } from '../src/state/persist'
import { configFrom } from '../src/state/store'
import { expect, test } from './fixtures'

const OPEN_WITHOUT_LAB = ['#/rebalance', '#/home', '#/market'] as const

async function openEachTab(page: Page): Promise<void> {
  for (const hash of OPEN_WITHOUT_LAB) {
    await page.goto(`/${hash}`)
    await page.reload()
    if (hash === '#/market') await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
    else await expect(page.getByTestId('account')).toBeAttached({ timeout: 20_000 })
    await expect(page.getByTestId(`tab-${hash.slice(2)}`)).toHaveAttribute('aria-current', 'page')
    // The lab is lazy-mounted: opening other tabs never mounts or fails it.
    await expect(page.locator('[data-testid="missing-data"], [data-testid="unreached"], [data-testid="unavailable"]')).toHaveCount(0)
    await expect(page.getByTestId(hash === '#/market' ? 'market-table' : 'account')).toBeVisible()
  }
}

test('a dataset that cannot be read fails only the lab tab', async ({ page }) => {
  await page.route('**/data/dataset.json', (route) => route.fulfill({ status: 500, body: 'down' }))
  // An error of the server is a file that was not received, not a file that is not there.
  await openEachTab(page)
  await page.goto('/#/lab')
  await expect(page.getByTestId('unreached')).toBeVisible({ timeout: 20_000 })
})

test('a wasm engine that cannot start fails only the lab tab', async ({ page }) => {
  await page.route('**/*.wasm', (route) => route.abort())
  await openEachTab(page)
  await page.goto('/#/lab')
  await expect(page.getByTestId('run-error')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('unavailable')).toHaveCount(0)
})

test('a tab whose code cannot be downloaded fails alone, and trying again opens it', async ({ page }) => {
  let down = true
  await page.route('**/assets/PhoneMarket-*.js', (route) => (down ? route.abort() : route.continue()))
  await page.goto('/#/home')
  await expect(page.getByTestId('account')).toBeAttached({ timeout: 20_000 })
  await page.getByTestId('tab-market').click()
  await expect(page.getByTestId('tab-load-error')).toBeVisible()
  // The rest of the app is still there.
  await page.getByTestId('tab-home').click()
  await expect(page.getByTestId('account')).toBeVisible()
  await page.getByTestId('tab-market').click()
  down = false
  await page.getByTestId('tab-load-error').getByRole('button', { name: '새로 고침' }).click()
  await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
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
    if (hash.startsWith('#/market')) {
      await expect(page.getByTestId('market-table')).toBeVisible({ timeout: 20_000 })
      await page.getByTestId('tab-lab').click()
    }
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

test('share links keep saved custom presets and ignore injected presets across reload', async ({ page }) => {
  const base = defaultState()
  const myPreset = { id: 'mine-1', name: '보존 프리셋', assets: [{ id: 'SPY', weight: 100 }] }
  const saved = serializeState({ ...base, customPresets: [myPreset] })
  const config = configFrom(base)
  const payload = {
    ...serializeConfig({ ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '공유 구성' } : p)) }),
    customPresets: [{ id: 'evil-1', name: '외부 프리셋', assets: [{ id: 'QQQM', weight: 100 }] }],
  }
  // `encodeShareHash` intentionally strips `customPresets`, and `toBase64Url` is internal to `src/state/config.ts`.
  const bytes = new TextEncoder().encode(JSON.stringify(payload))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const crafted = `#${HASH_KEY}${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`

  const readStored = () =>
    page.evaluate(() => {
      const raw = localStorage.getItem('pbl.state')
      if (!raw) return null
      const parsed = JSON.parse(raw) as { config: { portfolios: { name: string }[]; customPresets: { name: string }[] } }
      return {
        firstName: parsed.config.portfolios[0]?.name ?? null,
        presets: parsed.config.customPresets.map((p) => p.name),
      }
    })

  // Seed before the app boots so no prior pagehide listener can overwrite the seed.
  await page.addInitScript((raw) => {
    if (location.origin !== 'null' && localStorage.getItem('pbl.state') === null) {
      localStorage.setItem('pbl.state', raw)
    }
  }, saved)

  // Initial load with a crafted share link.
  await page.goto(`/${crafted}`)
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await expect(page.getByTestId('portfolio-name').first()).toHaveValue('공유 구성', { timeout: 20_000 })
  await expect.poll(readStored, { timeout: 5_000 }).toEqual({ firstName: '공유 구성', presets: ['보존 프리셋'] })

  // Live link arrival while the lab is open.
  const liveLink = encodeShareHash({ ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '열린 화면 공유' } : p)) })
  await page.evaluate((hash) => void (window.location.hash = hash), liveLink)
  await expect(page.getByTestId('portfolio-name').first()).toHaveValue('열린 화면 공유', { timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('')
  await expect.poll(readStored, { timeout: 5_000 }).toEqual({ firstName: '열린 화면 공유', presets: ['보존 프리셋'] })

  // Reopen the hashless lab path to verify restoration from persistence without reapplying any share link.
  await page.goto('about:blank')
  await page.goto('/')
  expect(new URL(page.url()).hash).toBe('')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await expect(page.getByTestId('portfolio-name').first()).toHaveValue('열린 화면 공유', { timeout: 20_000 })
  expect(await readStored()).toEqual({ firstName: '열린 화면 공유', presets: ['보존 프리셋'] })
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
