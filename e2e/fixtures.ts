// Specs import `test` from here instead of '@playwright/test': every page then gets the synthetic dataset at the URL
// the app already asks for (`/data/dataset.json`, `/data/manifest.json`, docs/CONTRACT.md §6), so no app code changes
// and the real data in public/data (if any) is never served to a test.

import { test as base, expect } from '@playwright/test'

declare const process: { env: Record<string, string | undefined> }

export { expect }

export const test = base.extend({
  page: async ({ page }, use) => {
    const dir = process.env.PBL_E2E_FIXTURE_DIR
    if (!dir) throw new Error('PBL_E2E_FIXTURE_DIR is not set: e2e/global-setup.mjs did not run.')
    for (const file of ['dataset.json', 'manifest.json', 'market.json']) {
      await page.route(`**/data/${file}`, (route) => route.fulfill({ path: `${dir}/${file}`, contentType: 'application/json' }))
    }
    await use(page)
  },
})

/**
 * Opens a screen by the app's own buttons at any width. From 768 every screen has its tab; a phone has four tabs. A phone's rebalance screen is the home itself, which the notification's
 * address opens, and its log is opened by its address too: the menu row needs a session (e2e/phone-menu.spec.ts).
 */
export async function goTab(page: import('@playwright/test').Page, id: 'home' | 'market' | 'rebalance' | 'lab' | 'forecast' | 'log'): Promise<void> {
  const phone = (page.viewportSize()?.width ?? 1280) < 768
  if (phone && (id === 'rebalance' || id === 'log')) await page.evaluate((hash) => void (window.location.hash = hash), `#/${id}`)
  else await page.getByTestId(`tab-${id}`).click()
}

/**
 * Makes React draw later than the next frame, as it can on a busy machine: what it schedules goes through a message
 * port, and each message waits (#201). Call it before the page is opened.
 */
export async function drawLate(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    const send = MessagePort.prototype.postMessage as (this: MessagePort, ...message: unknown[]) => void
    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
      setTimeout(() => send.apply(this, message), 60)
    } as typeof MessagePort.prototype.postMessage
  })
}

/** Opens a lab panel when the current layout shows panel tabs. */
export async function openPanel(page: import('@playwright/test').Page, key: 'comp' | 'cond' | 'exp' | 'res'): Promise<void> {
  const button = page.locator(`.panelbar [data-p="${key}"]`)
  if (await button.isVisible()) await button.click()
}

/** Monthly rebalancing gives the weights help tip its longest explanation. */
export async function monthlyResults(page: import('@playwright/test').Page): Promise<void> {
  await openPanel(page, 'cond')
  await page.getByTestId('rebalance-controls').locator('select').first().selectOption('monthly')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 20_000 })
  await openPanel(page, 'res')
}

/** The app coming back to the front, as iOS reports it. */
export const comeBack = (page: import('@playwright/test').Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))

/** The message the service worker sends an open window when a notification is tapped. */
export const tapped = (page: import('@playwright/test').Page) => page.evaluate(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { pbl: 'notification' } })))

/** Holds responses matching the pattern until the returned function is called. */
export async function holdResponses(page: import('@playwright/test').Page, pattern: string): Promise<() => void> {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(pattern, async (route) => {
    await held
    await route.fallback()
  })
  return release
}

/** Lets the first `through` WASM requests by (one engine worker each), keeping the later workers waiting until released. */
export async function holdLaterWasm(page: import('@playwright/test').Page, through = 1): Promise<() => void> {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  await page.route('**/*.wasm', async (route) => {
    asked += 1
    if (asked > through) await held
    await route.fallback()
  })
  return release
}
