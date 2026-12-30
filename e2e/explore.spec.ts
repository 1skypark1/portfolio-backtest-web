// 탐색 and walk-forward on the synthetic fixture (docs/ROADMAP.md M4b). Waits are on state the page shows.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 1440, height: 1000 } })

async function openExplore(page: Page): Promise<void> {
  await page.goto('/#/lab')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await page.locator('.panelbar [data-p="exp"]').click()
  await expect(page.getByTestId('explore-panel')).toBeVisible()
}

test('the grid ranks candidates three ways and names no winner', async ({ page }) => {
  await openExplore(page)
  // QQQM and SCHD hold 75%: in 5%p steps that is 16 candidates over five windows.
  await expect(page.getByTestId('explore-plan')).toContainText('후보 16개 × 5개 구간 = 80회')
  await page.getByTestId('explore-run').click()
  await expect(page.getByTestId('explore-result')).toBeVisible()
  await expect(page.getByTestId('explore-summary')).toContainText('전체 기간')
  await expect(page.getByTestId('explore-summary')).toContainText('표본 외')
  await expect(page.getByTestId('explore-summary')).toContainText('실제 데이터만')
  await expect(page.getByTestId('explore-rows').getByTestId('explore-row')).toHaveCount(15)
  await expect(page.getByTestId('explore-elapsed')).toHaveText(/초$/)
  await page.getByTestId('explore-more').click()
  await expect(page.getByTestId('explore-rows').getByTestId('explore-row')).toHaveCount(16)
  // Sorting by the held-out rank puts a candidate whose held-out rank is 1 first (the third cell of a row).
  await page.getByTestId('explore-sort').selectOption('testRank')
  await expect(page.getByTestId('explore-row').first().locator('dl > div').nth(2).locator('dd')).toHaveText(/(?:^|\s)1위\/16$/)
  // Changing the step marks the old result as outdated instead of silently keeping it.
  await page.getByTestId('explore-step').selectOption('25')
  await expect(page.getByTestId('explore-outdated')).toBeVisible()
})

test('a grid that is too small is refused with a reason', async ({ page }) => {
  await openExplore(page)
  await page.getByTestId('explore-asset-QQQM').uncheck()
  await expect(page.getByTestId('explore-plan')).toContainText('2개 이상')
  await expect(page.getByTestId('explore-run')).toBeDisabled()
})

test('a held-out tail longer than the analysis period is refused', async ({ page }) => {
  await openExplore(page)
  await page.getByTestId('explore-holdout').fill('20')
  await expect(page.getByTestId('explore-plan')).toContainText('학습 구간이 1년보다 짧습니다')
  await expect(page.getByTestId('explore-run')).toBeDisabled()
})

test('walk-forward picks on the training window and chains the test windows', async ({ page }) => {
  await openExplore(page)
  await page.getByTestId('explore-mode').getByRole('radio', { name: 'walk-forward' }).check()
  await page.getByTestId('explore-run').click()
  await expect(page.getByTestId('walk-result')).toBeVisible()
  // 2000-01 to 2014-12 with a 5-year training window and 1-year tests: nine folds (the tenth would end in 2015).
  await expect(page.getByTestId('walk-rows').getByTestId('walk-row')).toHaveCount(9)
  await expect(page.getByTestId('walk-summary')).toContainText('누적 수익')
  await expect(page.getByTestId('walk-elapsed')).toHaveText(/초$/)
})

test('stopping an exploration leaves no result and the screen usable', async ({ page }) => {
  await openExplore(page)
  await page.getByTestId('explore-mode').getByRole('radio', { name: 'walk-forward' }).check()
  // All four holdings in 10%p steps and one-year training: thousands of runs, so the stop lands while it is still going.
  await page.getByTestId('explore-asset-SGOV').check()
  await page.getByTestId('explore-asset-GLDM').check()
  await page.getByTestId('explore-step').selectOption('10')
  await page.getByTestId('walk-train').fill('1')
  await page.getByTestId('explore-run').click()
  await page.getByTestId('explore-stop').click()
  await expect(page.getByTestId('explore-run')).toBeVisible()
  await expect(page.getByTestId('walk-result')).toHaveCount(0)
})

// A phone has no exploration (#161): from 768 up.
for (const width of [768, 1024, 1440]) {
  test(`no horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await openExplore(page)
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('explore-result')).toBeVisible()
    const overflow = await page.evaluate(() => {
      const pane = document.querySelector('.panels') as HTMLElement
      return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, pane: pane.scrollWidth - pane.clientWidth }
    })
    expect(overflow).toEqual({ page: 0, pane: 0 })
  })
}
