import type { Page } from '@playwright/test'
import type { FakeGateway } from './gateway'

/** Sends a cancellation whose status cannot be read back. The target sheet must already be open. */
export async function cancelBeforeStatusError(page: Page, gw: FakeGateway): Promise<void> {
  await page.getByTestId('target-cancel').click()
  await page.waitForTimeout(100)
  gw.force.set('GET /api/v1/status', { status: 500 })
  await page.getByTestId('target-cancel-confirm').click()
}
