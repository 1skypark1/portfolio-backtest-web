// The wide screens (768 and up, #189): no tab runs sideways at the named widths, and whatever takes a press in a row of
// choices, inputs and buttons is at least 44px high, with a mouse as with a finger.

import type { Page } from '@playwright/test'
import { freshGateway, useGateway } from './fixtures/account/gateway'
import { expect, goTab, test } from './fixtures'
import { overflowOffenders } from './overflow'

const WIDTHS = [820, 1180, 1280, 1440]
const TABS = ['home', 'market', 'rebalance', 'lab', 'forecast', 'log'] as const

async function open(page: Page, width: number, tab: (typeof TABS)[number]): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await useGateway(page, freshGateway())
  await page.goto('/')
  await goTab(page, tab)
  if (tab === 'lab') await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible({ timeout: 20_000 })
  else if (tab === 'forecast') await expect(page.getByTestId('forecast')).toBeVisible({ timeout: 20_000 })
  else await expect(page.getByTestId(tab).first()).toBeVisible()
}

/** Visible controls of a row that are lower than 44px, as words. */
const low = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.btn, select, .field__box, .key, .segmented')]
      .filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 43.5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} ${el.getAttribute('data-testid') ?? ''} ${el.getBoundingClientRect().height}`),
  )

for (const width of WIDTHS) {
  for (const tab of TABS) {
    test(`${tab} at ${width} does not run sideways, and its controls are 44px high`, async ({ page }) => {
      await open(page, width, tab)
      await expect.poll(() => overflowOffenders(page)).toEqual([])
      expect(await low(page)).toEqual([])
    })
  }
}
