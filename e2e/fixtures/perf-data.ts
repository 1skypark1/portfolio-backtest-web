import type { Page } from '@playwright/test'

/** Explicit override for performance tests. Registered after the synthetic fixture's two lab routes. */
export async function servePerfData(page: Page, dir: string | undefined): Promise<void> {
  if (!dir) return
  for (const file of ['dataset.json', 'manifest.json']) {
    await page.route(`**/data/${file}`, (route) => route.fulfill({ path: `${dir}/${file}`, contentType: 'application/json' }))
  }
}
