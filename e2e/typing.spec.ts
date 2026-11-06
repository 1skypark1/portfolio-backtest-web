// Amount fields group digits while the owner types (GitHub issue #2): commas appear at once and the caret stays put.
// Runs on the synthetic fixture of e2e/fixtures.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 1440, height: 1000 } })

async function amountField(page: Page): Promise<Locator> {
  await page.goto('/')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
  await page.locator('.panelbar [data-p="cond"]').click()
  const field = page.getByTestId('initial-amount')
  await expect(field).toBeVisible()
  return field
}

/** Home and End move the page on macOS, so place the caret directly. */
const placeCaret = (field: Locator, at: number): Promise<void> => field.evaluate((el: HTMLInputElement, n) => el.setSelectionRange(n, n), at)

/** The caret as a digit count, so the check does not depend on where the commas fall. */
const caretDigits = (field: Locator): Promise<number> =>
  field.evaluate((el: HTMLInputElement) => el.value.slice(0, el.selectionStart ?? 0).replace(/,/g, '').length)

test('commas appear while typing and the caret follows the typed digit', async ({ page }) => {
  const field = await amountField(page)
  await field.click()
  await page.keyboard.press('ControlOrMeta+a')
  const typed = '1234567'
  for (let i = 1; i <= typed.length; i++) {
    await page.keyboard.type(typed[i - 1]!)
    expect(await caretDigits(field)).toBe(i)
    expect(await field.evaluate((el: HTMLInputElement) => el.selectionStart === el.value.length)).toBe(true)
  }
  await expect(field).toHaveValue('1,234,567')
})

test('inserting in the middle keeps the caret right after the new digit', async ({ page }) => {
  const field = await amountField(page)
  await field.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('1234')
  await expect(field).toHaveValue('1,234')
  await placeCaret(field, 1)
  await page.keyboard.type('9')
  await expect(field).toHaveValue('19,234')
  expect(await caretDigits(field)).toBe(2)
  await page.keyboard.type('8')
  await expect(field).toHaveValue('198,234')
  expect(await caretDigits(field)).toBe(3)
})

test('backspace right after a comma deletes the digit before it', async ({ page }) => {
  const field = await amountField(page)
  await field.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('1234')
  await placeCaret(field, 2) // right after the comma
  await page.keyboard.press('Backspace')
  await expect(field).toHaveValue('234')
  expect(await caretDigits(field)).toBe(0)
})

test('a pasted amount with commas is accepted and overwrite-after-select-all works', async ({ page }) => {
  const field = await amountField(page)
  await field.click()
  await page.keyboard.press('ControlOrMeta+a')
  // fill() sets the whole text in one input event, which is what a paste delivers.
  await field.fill('1,000,000')
  await expect(field).toHaveValue('1,000,000')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('5')
  await expect(field).toHaveValue('5')
})

test('delete right before a comma deletes the digit after it', async ({ page }) => {
  const field = await amountField(page)
  await field.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('1234')
  await placeCaret(field, 1) // right before the comma
  await page.keyboard.press('Delete')
  await expect(field).toHaveValue('134')
  expect(await caretDigits(field)).toBe(1)
})
