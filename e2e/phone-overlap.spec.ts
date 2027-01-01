// No word of a row or a card sits on another or is cut, on the phone's home, backtest, forecast, menu and log (#198).
// The market has its own (phone-market.spec.ts). Each screen also shows that the check sees: stacked on purpose, it fails.

import type { Page } from '@playwright/test'
import { freshGateway, useGateway, withWeights } from './fixtures/account/gateway'
import { syntheticForecastDocument } from './fixtures/forecast-form'
import { expect, test } from './fixtures'
import { overflowOffenders } from './overflow'
import { overlapOffenders } from './overlap'

async function account(page: Page): Promise<void> {
  await useGateway(page, freshGateway())
  await page.goto('/')
  await expect(page.getByTestId('home-status')).toBeVisible()
}

/** Each screen, and the rows and cards of it that are looked at. */
const SCREENS: readonly [name: string, rows: string, open: (page: Page) => Promise<void>][] = [
  [
    'the home, its weights and its order lines',
    '[data-testid="home"] :is(.phome__leg, .plist__row, .pstate, .phome__notice, .psec, .phome__total)',
    async (page) => {
      await account(page)
      await expect(page.getByTestId('leg-row').first()).toBeVisible()
      await expect(page.getByTestId('position-row').first()).toBeVisible()
    },
  ],
  ...(
    [
      ['a target without ranges', 'none'],
      ['a band of no width', 'flat'],
    ] as const
  ).map(
    ([name, kind]): [string, string, (page: Page) => Promise<void>] => [
        `the home with ${name}`,
        '[data-testid="home"] :is(.plist__row, .pstate, .psec, .phome__total)',
        async (page: Page) => {
          await useGateway(page, withWeights(kind))
          await page.goto('/')
          await expect(page.getByTestId('position-row')).toHaveCount(3)
        },
      ],
  ),
  [
    'the backtest',
    '[data-testid="display"] :is(.pbig, .pcard, .psec, .data-update)',
    async (page) => {
      await page.goto('/#/lab')
      await expect(page.getByTestId('phone-row-weights')).toBeVisible({ timeout: 30_000 })
    },
  ],
  [
    'the forecast',
    '.pfut__scroll :is(.pbig, .pcard, .psec, .data-update)',
    async (page) => {
      await page.route('**/api/v1/life-plan*', (route) => route.fulfill({ json: { version: 1, plan: syntheticForecastDocument('2026-12') } }))
      await page.goto('/#/forecast')
      await expect(page.getByTestId('forecast-earliest')).not.toHaveText('찾는 중', { timeout: 60_000 })
    },
  ],
  [
    'the menu',
    '[data-testid="phone-menu"] .settings__in',
    async (page) => {
      await account(page)
      await page.getByTestId('phone-menu-open').click()
      await expect(page.getByTestId('phone-menu-log')).toBeVisible()
    },
  ],
  [
    'the log',
    '[data-testid="log"] :is(.acct-card, .plate, .pcard, .acct-log__row)',
    async (page) => {
      await account(page)
      await page.getByTestId('phone-menu-open').click()
      await page.getByTestId('phone-menu-log').getByRole('button').click()
      await expect(page.getByTestId('log-row').first()).toBeVisible()
    },
  ],
]

for (const [name, rows, open] of SCREENS) {
  for (const width of [320, 390, 430]) {
    for (const size of ['100%', '200%']) {
      test(`on ${name} at ${width} with ${size} text no word sits on another or is cut`, async ({ page }) => {
        // All of a screen in one window, so that nothing of it is scrolled away under the frame.
        await page.setViewportSize({ width, height: 6000 })
        await page.addInitScript((font) => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = font)), size)
        await open(page)
        await expect.poll(() => overlapOffenders(page, rows)).toEqual([])
        expect(await overflowOffenders(page)).toEqual([])
      })
    }
  }

  test(`on ${name} the check fails when words are made to sit on each other`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 6000 })
    await open(page)
    await page.addStyleTag({ content: `${rows} { position: relative !important; min-height: 3000px; overflow: visible !important } ${rows} * { position: absolute !important; left: 0 !important; top: 0 !important; margin: 0 !important; width: max-content !important; height: auto !important; overflow: visible !important }` })
    expect(await overlapOffenders(page, rows)).toContainEqual(expect.stringContaining('lies on'))
  })
}
