// The 원/달러 paragraph in the 기준일 "?" (#72): the ordinary lag, 확인 필요, and no lag, on a phone and on a wide screen. Synthetic
// market fixtures only.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { fifteenAssets } from './fixtures/fifteen-assets'

const LATE = '평일 7일을 넘게 밀리면 「확인 필요」로 표시합니다.'
const REVIEW = '보통의 지연(평일 7일)을 넘었거나 다른 검사에 걸려'

async function open(page: Page, assets: object[]): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-11T03:00:00Z'))
  await page.route('**/data/market.json', (route) => route.fulfill({ json: { schemaVersion: 1, generatedAt: '2026-11-10T23:00:00+00:00', staleAfterTradingDays: 3, assets } }))
  await page.goto('/#/market')
  await page.getByTestId('market-summary-asof').getByRole('button').click()
  await expect(page.locator('.tip__pop')).toBeVisible()
}

/** The box is on the screen whole, and its last paragraph can be scrolled into the body that holds it. */
async function expectWhole(page: Page): Promise<void> {
  const view = page.viewportSize()!
  const box = (await page.locator('.tip__pop').boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
  expect(box.y + box.height).toBeLessThanOrEqual(view.height + 1)
  const last = page.locator('.tip__p').last()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
}

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height } })

    test('explains the ordinary lag, and gives the focus back on Escape and 닫기', async ({ page }, info) => {
      await open(page, fifteenAssets())
      const pop = page.locator('.tip__pop')
      await expect(pop).toContainText(LATE)
      await expect(pop).not.toContainText(REVIEW)
      await expectWhole(page)
      await page.screenshot({ path: info.outputPath(`late-${width}.png`) })
      const mark = page.getByTestId('market-summary-asof').getByRole('button', { name: /설명$/ }).first()
      await page.keyboard.press('Escape')
      await expect(pop).toHaveCount(0)
      await expect(mark).toBeFocused()
      await mark.press('Enter')
      await pop.getByRole('button', { name: '닫기' }).click()
      await expect(mark).toBeFocused()
    })

    test('says so when 원/달러 is 확인 필요', async ({ page }, info) => {
      const assets = fifteenAssets().map((a) => (a.id === 'USDKRW' ? { ...a, check: { state: 'needsReview', reasons: ['x'], ran: a.check.ran } } : a))
      await open(page, assets)
      await expect(page.locator('.tip__pop')).toContainText(REVIEW)
      await expect(page.locator('.tip__pop')).not.toContainText(LATE)
      await expectWhole(page)
      await page.screenshot({ path: info.outputPath(`review-${width}.png`) })
    })

    test('adds nothing when 원/달러 is on the latest 기준일', async ({ page }) => {
      const all = fifteenAssets()
      const full = all.find((a) => a.id === 'SP500')!
      await open(page, all.map((a) => (a.id === 'USDKRW' ? { ...a, dates: full.dates, levels: full.levels } : a)))
      await expect(page.locator('.tip__pop')).not.toContainText('DEXKOUS')
    })
  })
}
