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
