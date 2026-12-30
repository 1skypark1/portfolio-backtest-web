import type { Page } from '@playwright/test'
import { expect, goTab } from '../fixtures'

/** Distinctive amounts, so that a leak anywhere can be searched for. */
export const ASSET = '123456789'
export const INCOME = '7654321'
export const LIVING = '3333333'

export async function openForecast(page: Page): Promise<void> {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await goTab(page, 'forecast')
  await expect(page.getByTestId('forecast')).toBeVisible()
}

export async function typeForecastField(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId)
  await field.fill(value)
  await field.press('Tab')
}

/** Fills every required field and copies the lab's first portfolio. The input panel must be the one on screen. */
export async function fillPlan(page: Page, asset = ASSET): Promise<void> {
  await typeForecastField(page, 'fc-current-age', '35')
  await typeForecastField(page, 'fc-retirement-age', '55')
  await typeForecastField(page, 'fc-asset-a1-amount', asset)
  await typeForecastField(page, 'fc-income-i1-amount', INCOME)
  await typeForecastField(page, 'fc-expense-e1-amount', LIVING)
  await page.getByTestId('fc-asset-a1-portfolio').selectOption({ index: 1 })
}

/** Returns a switch: once called, every later retirement search fails while the base forecast keeps running. */
export async function stubSearchFailure(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, message: { options?: { retirementSearch?: boolean } }, ...rest: unknown[]) {
      if (message?.options?.retirementSearch && (window as { failSearch?: boolean }).failSearch) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'killed by the test' })))
      else (post as (...args: unknown[]) => void).call(this, message, ...rest)
    } as typeof post
  })
  return () => page.evaluate(() => void ((window as { failSearch?: boolean }).failSearch = true))
}
